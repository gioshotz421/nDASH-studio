#include "sensors_task.h"
#include "board.h"
#include "layout.h"
#include "odometer.h"
#include "signals.h"

#include <driver/i2c_master.h>
#include <esp_log.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <math.h>
#include <nvs.h>
#include <string.h>

static const char *TAG = "sensors";

#define ADS_ADDR 0x48
#define ADS_REG_CONV 0x00
#define ADS_REG_CFG 0x01
// single shot, AIN3 against GND, +-4.096 V, 128 SPS, comparator off
#define ADS_CFG_A3 0xF383
#define ADS_VOLT_PER_LSB (4.096f / 32768.0f)

#define FUEL_V_MIN 0.03f  // below: the wire is shorted to ground
#define FUEL_V_MAX 3.25f  // above: open circuit (3.3 V rail)
#define FUEL_TAU_SLOW_S 6.0f
#define FUEL_TAU_FAST_S 1.0f
#define SAMPLE_MS 100

#define FUEL_NVS_NS "mdash"
#define FUEL_NVS_KEY "fuelcal"

typedef struct {
  uint32_t magic;
  lnd_fuel_point_t slots[LND_FUEL_SLOTS];
  float tank_gal, pullup_ohm;
} fuel_store_t;
#define FUEL_MAGIC 0x46554C31u

static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED;
static lnd_fuel_status_t s_fuel = {.tank_gal = 15.7f, .pullup_ohm = 220.0f};

// ---------------------------------------------------------------------------------------------
// Calibration storage and maths
// ---------------------------------------------------------------------------------------------
static void fuel_save(void)
{
  fuel_store_t st;
  memset(&st, 0, sizeof(st));
  st.magic = FUEL_MAGIC;
  portENTER_CRITICAL(&s_lock);
  memcpy(st.slots, s_fuel.slots, sizeof(st.slots));
  st.tank_gal = s_fuel.tank_gal;
  st.pullup_ohm = s_fuel.pullup_ohm;
  portEXIT_CRITICAL(&s_lock);
  nvs_handle_t h;
  if (nvs_open(FUEL_NVS_NS, NVS_READWRITE, &h) == ESP_OK)
  {
    nvs_set_blob(h, FUEL_NVS_KEY, &st, sizeof(st));
    nvs_commit(h);
    nvs_close(h);
  }
}

static void fuel_load(void)
{
  nvs_handle_t h;
  if (nvs_open(FUEL_NVS_NS, NVS_READONLY, &h) != ESP_OK)
  {
    return;
  }
  fuel_store_t st;
  size_t len = sizeof(st);
  if (nvs_get_blob(h, FUEL_NVS_KEY, &st, &len) == ESP_OK && len == sizeof(st) && st.magic == FUEL_MAGIC)
  {
    portENTER_CRITICAL(&s_lock);
    memcpy(s_fuel.slots, st.slots, sizeof(st.slots));
    if (st.tank_gal > 1 && st.tank_gal < 100) s_fuel.tank_gal = st.tank_gal;
    if (st.pullup_ohm > 1) s_fuel.pullup_ohm = st.pullup_ohm;
    portEXIT_CRITICAL(&s_lock);
  }
  nvs_close(h);
}

// Collects the set points sorted by voltage; false if fewer than two or the percentages do not
// follow the voltage steadily in one direction.
static int sorted_points(const lnd_fuel_point_t *slots, float v[LND_FUEL_SLOTS], float p[LND_FUEL_SLOTS], bool *ok)
{
  int n = 0;
  for (int i = 0; i < LND_FUEL_SLOTS; i++)
  {
    if (slots[i].set)
    {
      v[n] = slots[i].volts;
      p[n] = slots[i].pct;
      n++;
    }
  }
  for (int i = 1; i < n; i++)  // insertion sort by voltage
  {
    for (int j = i; j > 0 && v[j] < v[j - 1]; j--)
    {
      float t = v[j]; v[j] = v[j - 1]; v[j - 1] = t;
      t = p[j]; p[j] = p[j - 1]; p[j - 1] = t;
    }
  }
  bool up = true, down = true;
  for (int i = 1; i < n; i++)
  {
    if (!(v[i] - v[i - 1] > 0.005f)) { *ok = false; return n; }
    if (!(p[i] > p[i - 1])) up = false;
    if (!(p[i] < p[i - 1])) down = false;
  }
  *ok = up || down;
  return n;
}

static bool fuel_convert(const lnd_fuel_point_t *slots, float volts, float *pct)
{
  float v[LND_FUEL_SLOTS], p[LND_FUEL_SLOTS];
  bool ok = false;
  const int n = sorted_points(slots, v, p, &ok);
  if (n < 2 || !ok)
  {
    return false;
  }
  int k = 0;  // the segment k..k+1 used (the end ones extend outwards)
  while (k < n - 2 && volts > v[k + 1])
  {
    k++;
  }
  const float x = p[k] + (p[k + 1] - p[k]) * (volts - v[k]) / (v[k + 1] - v[k]);
  *pct = x < 0 ? 0 : (x > 100 ? 100 : x);
  return true;
}

void lnd_fuel_get_status(lnd_fuel_status_t *out)
{
  portENTER_CRITICAL(&s_lock);
  *out = s_fuel;
  portEXIT_CRITICAL(&s_lock);
}

esp_err_t lnd_fuel_set_point(int slot, bool capture, float volts, float pct)
{
  if (slot < 0 || slot >= LND_FUEL_SLOTS || !(pct >= 0 && pct <= 100))
  {
    return ESP_ERR_INVALID_ARG;
  }
  portENTER_CRITICAL(&s_lock);
  if (capture)
  {
    volts = s_fuel.volts_fast;
  }
  const bool usable = s_fuel.present || !capture;
  lnd_fuel_point_t trial[LND_FUEL_SLOTS];
  memcpy(trial, s_fuel.slots, sizeof(trial));
  portEXIT_CRITICAL(&s_lock);
  if (!usable || !(volts > FUEL_V_MIN && volts < FUEL_V_MAX))
  {
    return ESP_ERR_INVALID_ARG;
  }
  trial[slot] = (lnd_fuel_point_t){.set = true, .volts = volts, .pct = pct};
  float v[LND_FUEL_SLOTS], p[LND_FUEL_SLOTS];
  bool ok = false;
  const int n = sorted_points(trial, v, p, &ok);
  if (n >= 2 && !ok)
  {
    return ESP_ERR_INVALID_STATE;
  }
  portENTER_CRITICAL(&s_lock);
  s_fuel.slots[slot] = trial[slot];
  portEXIT_CRITICAL(&s_lock);
  fuel_save();
  return ESP_OK;
}

esp_err_t lnd_fuel_clear_point(int slot)
{
  if (slot < 0 || slot >= LND_FUEL_SLOTS)
  {
    return ESP_ERR_INVALID_ARG;
  }
  portENTER_CRITICAL(&s_lock);
  s_fuel.slots[slot].set = false;
  portEXIT_CRITICAL(&s_lock);
  fuel_save();
  return ESP_OK;
}

void lnd_fuel_clear_all(void)
{
  portENTER_CRITICAL(&s_lock);
  memset(s_fuel.slots, 0, sizeof(s_fuel.slots));
  portEXIT_CRITICAL(&s_lock);
  fuel_save();
}

void lnd_fuel_set_tank(float gallons)
{
  if (gallons > 1 && gallons < 100)
  {
    portENTER_CRITICAL(&s_lock);
    s_fuel.tank_gal = gallons;
    portEXIT_CRITICAL(&s_lock);
    fuel_save();
  }
}

void lnd_fuel_set_pullup(float ohms)
{
  if (ohms > 1 && ohms < 1000000)
  {
    portENTER_CRITICAL(&s_lock);
    s_fuel.pullup_ohm = ohms;
    portEXIT_CRITICAL(&s_lock);
    fuel_save();
  }
}

// ---------------------------------------------------------------------------------------------
// ADS1115
// ---------------------------------------------------------------------------------------------
static i2c_master_dev_handle_t s_ads;

static bool ads_attach(void)
{
  i2c_master_bus_handle_t bus = (i2c_master_bus_handle_t)lnd_board_i2c_bus();
  if (bus == NULL)
  {
    return false;
  }
  if (i2c_master_probe(bus, ADS_ADDR, 50) != ESP_OK)
  {
    return false;
  }
  const i2c_device_config_t cfg = {
      .dev_addr_length = I2C_ADDR_BIT_LEN_7,
      .device_address = ADS_ADDR,
      .scl_speed_hz = 100000,
  };
  if (i2c_master_bus_add_device(bus, &cfg, &s_ads) != ESP_OK)
  {
    return false;
  }
  ESP_LOGI(TAG, "ADS1115 found at 0x%02x", ADS_ADDR);
  return true;
}

// One single-shot conversion of A3; false on a bus error.
static bool ads_read_a3(float *volts)
{
  const uint8_t cfg[3] = {ADS_REG_CFG, ADS_CFG_A3 >> 8, ADS_CFG_A3 & 0xFF};
  if (i2c_master_transmit(s_ads, cfg, sizeof(cfg), 50) != ESP_OK)
  {
    return false;
  }
  vTaskDelay(pdMS_TO_TICKS(10));  // 128 SPS: 7.8 ms
  const uint8_t reg = ADS_REG_CONV;
  uint8_t rx[2];
  if (i2c_master_transmit_receive(s_ads, &reg, 1, rx, 2, 50) != ESP_OK)
  {
    return false;
  }
  const int16_t raw = (int16_t)(((uint16_t)rx[0] << 8) | rx[1]);
  *volts = (float)raw * ADS_VOLT_PER_LSB;
  return true;
}

// ---------------------------------------------------------------------------------------------
// Gear
// ---------------------------------------------------------------------------------------------
typedef struct {
  int rpm_id, speed_id, gear_id;
  int stable, cand, cand_count;
  int64_t last_good_us;
} gear_state_t;

static int gear_match(const lnd_gear_cfg_t *g, float rpm, float mph)
{
  if (mph < 5.0f || rpm < 500.0f || g->axle <= 0 || g->tire <= 0)
  {
    return 0;
  }
  const float ratio = rpm * g->tire / (mph * 336.13f * g->axle);
  int best = 0;
  float best_err = 0.08f;  // within 8 %
  for (int i = 0; i < g->count; i++)
  {
    const float err = fabsf(ratio / g->ratios[i] - 1.0f);
    if (err < best_err)
    {
      best_err = err;
      best = i + 1;
    }
  }
  return best;
}

static void gear_step(gear_state_t *s, const lnd_gear_cfg_t *cfg)
{
  float rpm = 0, mph = 0;
  const bool ok = lnd_signal_get(s->rpm_id, &rpm) && lnd_signal_get(s->speed_id, &mph);
  const int cand = ok ? gear_match(cfg, rpm, mph) : 0;
  const int64_t now = esp_timer_get_time();
  if (cand > 0)
  {
    if (cand == s->stable)
    {
      s->last_good_us = now;
      s->cand_count = 0;
    }
    else
    {
      s->cand_count = (cand == s->cand) ? s->cand_count + 1 : 1;
      s->cand = cand;
      if (s->cand_count >= 3)  // the same answer for 3 looks (150 ms): a real change
      {
        s->stable = cand;
        s->last_good_us = now;
        s->cand_count = 0;
      }
    }
  }
  else if (now - s->last_good_us > 600000)  // nothing fits for 0.6 s (clutch in, wheelspin): no gear
  {
    s->stable = 0;
  }
  if (s->stable > 0 && !lnd_signal_sim_is_enabled())
  {
    lnd_signal_set(s->gear_id, (float)s->stable);
  }
}

// ---------------------------------------------------------------------------------------------
// Task
// ---------------------------------------------------------------------------------------------
static void sensors_task(void *arg)
{
  (void)arg;
  fuel_load();
  const int fuel_id = lnd_signal_id("fuel_level");
  lnd_signal_set_timeout(fuel_id, 3000);
  gear_state_t gs = {.rpm_id = lnd_signal_id("rpm"), .speed_id = lnd_signal_id("speed"), .gear_id = lnd_signal_id("gear")};
  lnd_signal_set_timeout(gs.gear_id, 800);

  lnd_gear_cfg_t gear;
  lnd_layout_get_gear(&gear);
  uint32_t gear_gen = lnd_layout_generation();

  lnd_odo_init();
  {
    lnd_odo_cfg_t oc;
    lnd_layout_get_odo(&oc);
    lnd_odo_apply_layout(oc.has, oc.miles, oc.rev);
  }
  int64_t odo_us = esp_timer_get_time();
  const int speed_id = lnd_signal_id("speed");

  bool have_ads = false;
  bool primed = false;
  float slow = 0, fast = 0;
  int bad_reads = 0, tick = 0;
  int64_t next_attach_us = 0;
  int64_t last_us = esp_timer_get_time();

  for (;;)
  {
    // gear, every 50 ms
    if (lnd_layout_generation() != gear_gen)
    {
      gear_gen = lnd_layout_generation();
      lnd_layout_get_gear(&gear);
      lnd_odo_cfg_t oc;
      lnd_layout_get_odo(&oc);
      lnd_odo_apply_layout(oc.has, oc.miles, oc.rev);
    }
    gear_step(&gs, &gear);
    {
      const int64_t t = esp_timer_get_time();
      float mph = 0;
      const bool ok = !lnd_signal_sim_is_enabled() && lnd_signal_get(speed_id, &mph);
      lnd_odo_step(mph, ok, (float)(t - odo_us) / 1e6f);
      odo_us = t;
    }

    // fuel, every SAMPLE_MS
    if ((tick++ % (SAMPLE_MS / 50)) == 0)
    {
      const int64_t now = esp_timer_get_time();
      if (!have_ads && now >= next_attach_us)
      {
        have_ads = ads_attach();
        next_attach_us = now + 5000000;
        primed = false;
      }
      float v = 0;
      if (have_ads && ads_read_a3(&v))
      {
        bad_reads = 0;
        const float dt = (float)(now - last_us) / 1e6f;
        if (!primed || !(v > FUEL_V_MIN && v < FUEL_V_MAX))
        {
          if (v > FUEL_V_MIN && v < FUEL_V_MAX && !primed)
          {
            slow = fast = v;
            primed = true;
          }
        }
        else
        {
          fast += (v - fast) * fminf(1.0f, dt / FUEL_TAU_FAST_S);
          slow += (v - slow) * fminf(1.0f, dt / FUEL_TAU_SLOW_S);
        }
        const bool sensor_ok = primed && v > FUEL_V_MIN && v < FUEL_V_MAX;
        float pct = 0;
        bool cal;
        portENTER_CRITICAL(&s_lock);
        s_fuel.present = true;
        s_fuel.sensor_ok = sensor_ok;
        s_fuel.volts = sensor_ok ? slow : v;
        s_fuel.volts_fast = sensor_ok ? fast : v;
        cal = fuel_convert(s_fuel.slots, slow, &pct);
        s_fuel.calibrated = cal;
        s_fuel.pct = pct;
        portEXIT_CRITICAL(&s_lock);
        if (sensor_ok && cal && !lnd_signal_sim_is_enabled())
        {
          lnd_signal_set(fuel_id, pct);
        }
      }
      else if (have_ads && ++bad_reads > 20)  // lost the chip: look for it again
      {
        have_ads = false;
        bad_reads = 0;
        portENTER_CRITICAL(&s_lock);
        s_fuel.present = false;
        s_fuel.sensor_ok = false;
        portEXIT_CRITICAL(&s_lock);
      }
      last_us = now;
    }
    vTaskDelay(pdMS_TO_TICKS(50));
  }
}

void lnd_sensors_task_start(void)
{
  xTaskCreatePinnedToCore(sensors_task, "sensors", 4096, NULL, 3, NULL, 1);
}
