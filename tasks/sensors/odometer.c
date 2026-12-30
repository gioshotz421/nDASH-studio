#include "odometer.h"
#include "signals.h"

#include <esp_log.h>
#include <nvs.h>
#include <string.h>

#define ODO_NVS_NS "mdash"
#define ODO_NVS_KEY "odo"
#define ODO_MAGIC 0x4F444F31u  // "ODO1"
#define SAVE_EVERY_MILES 0.5
#define STOP_SAVE_S 5.0f
#define SPEED_MIN_MPH 0.5f   // below this the wheels are taken as standing (noise in the speed signal)
#define SPEED_MAX_MPH 300.0f
#define TRIP_ROLLOVER 10000.0

static const char *TAG = "odo";

typedef struct {
  uint32_t magic;
  uint32_t rev;
  double total, trip;
} odo_blob_t;

static odo_blob_t s_odo;
static double s_unsaved;       // miles since the last save
static float s_still_s;        // seconds standing since the last movement
static volatile bool s_reset_trip;
static bool s_pending_set;
static double s_pending_miles;
static uint32_t s_pending_rev;
static int s_id_total = -1, s_id_trip = -1;

static void odo_save(void)
{
  s_odo.magic = ODO_MAGIC;
  nvs_handle_t h;
  if (nvs_open(ODO_NVS_NS, NVS_READWRITE, &h) != 0)
  {
    ESP_LOGW(TAG, "cannot open storage");
    return;
  }
  nvs_set_blob(h, ODO_NVS_KEY, &s_odo, sizeof(s_odo));
  nvs_commit(h);
  nvs_close(h);
  s_unsaved = 0;
}

void lnd_odo_init(void)
{
  memset(&s_odo, 0, sizeof(s_odo));
  nvs_handle_t h;
  if (nvs_open(ODO_NVS_NS, NVS_READONLY, &h) == 0)
  {
    odo_blob_t b;
    size_t len = sizeof(b);
    if (nvs_get_blob(h, ODO_NVS_KEY, &b, &len) == 0 && len == sizeof(b) && b.magic == ODO_MAGIC && b.total >= 0 && b.total < 1e8 && b.trip >= 0 && b.trip < 1e8)
    {
      s_odo = b;
    }
    nvs_close(h);
  }
  s_unsaved = 0;
  s_still_s = 0;
  s_id_total = lnd_signal_id("odo_total");
  s_id_trip = lnd_signal_id("odo_trip");
  lnd_signal_set(s_id_total, (float)s_odo.total);
  lnd_signal_set(s_id_trip, (float)s_odo.trip);
}

void lnd_odo_apply_layout(bool has, float miles, uint32_t rev)
{
  if (has && miles >= 0 && miles < 1e7f && rev != s_odo.rev)
  {
    s_pending_miles = miles;
    s_pending_rev = rev;
    s_pending_set = true;
  }
}

void lnd_odo_reset_trip(void)
{
  s_reset_trip = true;
}

void lnd_odo_get(double *total, double *trip)
{
  *total = s_odo.total;
  *trip = s_odo.trip;
}

void lnd_odo_step(float mph, bool speed_ok, float dt_s)
{
  bool dirty = false;
  if (s_pending_set)
  {
    s_odo.total = s_pending_miles;
    s_odo.rev = s_pending_rev;
    s_pending_set = false;
    dirty = true;
  }
  if (s_reset_trip)
  {
    s_reset_trip = false;
    s_odo.trip = 0;
    dirty = true;
  }
  if (speed_ok && mph >= SPEED_MIN_MPH && mph < SPEED_MAX_MPH && dt_s > 0 && dt_s < 1.0f)
  {
    const double miles = (double)mph * (double)dt_s / 3600.0;
    s_odo.total += miles;
    s_odo.trip += miles;
    if (s_odo.trip >= TRIP_ROLLOVER)
    {
      s_odo.trip -= TRIP_ROLLOVER;
    }
    s_unsaved += miles;
    s_still_s = 0;
  }
  else
  {
    s_still_s += dt_s;
  }
  if (dirty || s_unsaved >= SAVE_EVERY_MILES || (s_unsaved > 0 && s_still_s >= STOP_SAVE_S))
  {
    odo_save();
  }
  lnd_signal_set(s_id_total, (float)s_odo.total);
  lnd_signal_set(s_id_trip, (float)s_odo.trip);
}
