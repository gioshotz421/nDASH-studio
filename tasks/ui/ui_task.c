#include "ui_task.h"
#include "board.h"
#include "conf.h"
#include "fps_overlay.h"
#include "images.h"
#include "layout.h"
#include "overlay.h"
#include "pdm.h"
#include "screens.h"
#include "settings.h"
#include "signals.h"
#include "units.h"

#include <esp_log.h>
#include <esp_lvgl_port.h>
#include <esp_timer.h>
#include <nvs.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

static const char *TAG = "ui_task";

#define LVGL_TICK_PERIOD_MS 5
#define LVGL_MAX_SLEEP_MS   500
#define OVERLAY_PERIOD_MS   250

static atomic_int s_screen_step;  // asked for by lnd_ui_screen_step(), taken by the UI task
static atomic_int s_tap_x, s_tap_y;  // asked for by lnd_ui_tap()
static atomic_bool s_tap_pending;

static lv_display_t *lvgl_start(void)
{
  const lvgl_port_cfg_t port_cfg = {
      .task_priority = LND_LVGL_TASK_PRIORITY,
      .task_stack = LND_LVGL_TASK_STACK,
      .task_affinity = LND_LVGL_TASK_CORE,
      .task_max_sleep_ms = LVGL_MAX_SLEEP_MS,
      .task_stack_caps = MALLOC_CAP_INTERNAL | MALLOC_CAP_DEFAULT,
      .timer_period_ms = LVGL_TICK_PERIOD_MS,
  };
  ESP_ERROR_CHECK(lvgl_port_init(&port_cfg));

  // Tear-free mode: LVGL draws straight into the panel's two PSRAM frame buffers
  // ("direct mode") and esp_lvgl_port swaps them at VSYNC. Needs the panel to be
  // created with LND_LCD_NUM_FBS == 2 (board.c).
  const lvgl_port_display_cfg_t disp_cfg = {
      .panel_handle = lnd_board_lcd_panel(),
      .buffer_size = LND_LCD_WIDTH * LND_LCD_HEIGHT,
      .double_buffer = true,
      .hres = LND_LCD_WIDTH,
      .vres = LND_LCD_HEIGHT,
      .color_format = LV_COLOR_FORMAT_RGB565,
      .flags = {
          .direct_mode = true,
      },
  };
  const lvgl_port_display_rgb_cfg_t rgb_cfg = {
      .flags = {
          .bb_mode = true,
          .avoid_tearing = true,
      },
  };
  lv_display_t *disp = lvgl_port_add_disp_rgb(&disp_cfg, &rgb_cfg);
  configASSERT(disp != NULL);

  // No LVGL input device: nothing on the screen is touchable, the gestures come from touch_task.
  return disp;
}

// The screen that was showing is remembered across power cycles: stored a few seconds after the last change
// (so flicking through the screens does not wear the flash) and restored at start.
#define LAST_SCREEN_KEY "lastscr"
#define LAST_SCREEN_SAVE_DELAY_MS 5000

static int last_screen_load(void)
{
  nvs_handle_t h;
  uint8_t v = 0;
  if (nvs_open(LND_CONFIG_NVS_NAMESPACE, NVS_READONLY, &h) != ESP_OK)
  {
    return 0;
  }
  if (nvs_get_u8(h, LAST_SCREEN_KEY, &v) != ESP_OK)
  {
    v = 0;
  }
  nvs_close(h);
  return v;
}

static void last_screen_save(int index)
{
  nvs_handle_t h;
  if (nvs_open(LND_CONFIG_NVS_NAMESPACE, NVS_READWRITE, &h) != ESP_OK)
  {
    return;
  }
  nvs_set_u8(h, LAST_SCREEN_KEY, (uint8_t)index);
  nvs_commit(h);
  nvs_close(h);
}

// ---- start-up splash: black, the Street Mod Performance logo fades in, a line draws under it, then everything fades out.
// About 3 seconds in all. The screens are already built under it and keep updating.
#define SPLASH_IN_MS   600
#define SPLASH_HOLD_MS 1900
#define SPLASH_OUT_MS  500

static void splash_opa_cb(void *obj, int32_t v)
{
  lv_obj_set_style_opa((lv_obj_t *)obj, (lv_opa_t)v, 0);
}

static void splash_bar_cb(void *obj, int32_t v)
{
  lv_obj_set_width((lv_obj_t *)obj, v);
}

static void splash_done_cb(lv_anim_t *a)
{
  lv_obj_delete((lv_obj_t *)a->var);
}

static void splash_start(void)
{
  const lv_image_dsc_t *logo = lnd_needle_image("smp_logo");
  if (logo == NULL)
  {
    return;
  }
  lv_obj_t *cover = lv_obj_create(lv_layer_top());
  lv_obj_remove_style_all(cover);
  lv_obj_set_size(cover, LND_LCD_WIDTH, LND_LCD_HEIGHT);
  lv_obj_set_style_bg_color(cover, lv_color_black(), 0);
  lv_obj_set_style_bg_opa(cover, LV_OPA_COVER, 0);
  lv_obj_remove_flag(cover, LV_OBJ_FLAG_SCROLLABLE);

  // the logo and the line sit in a group that fades in over the black cover
  lv_obj_t *grp = lv_obj_create(cover);
  lv_obj_remove_style_all(grp);
  lv_obj_set_size(grp, LND_LCD_WIDTH, LND_LCD_HEIGHT);
  lv_obj_remove_flag(grp, LV_OBJ_FLAG_SCROLLABLE);
  lv_obj_set_style_opa(grp, LV_OPA_TRANSP, 0);

  // the logo at twice its stored size, centred a little above the middle
  lv_obj_t *im = lv_image_create(grp);
  lv_image_set_src(im, logo);
  lv_image_set_scale(im, 512);
  lv_image_set_pivot(im, 0, 0);
  const int iw = logo->header.w * 2, ih = logo->header.h * 2;
  lv_obj_set_size(im, logo->header.w, logo->header.h);
  lv_obj_set_pos(im, (LND_LCD_WIDTH - iw) / 2, (LND_LCD_HEIGHT - ih) / 2 - 20);

  // a thin line in the logo's blue that draws itself from the centre outwards
  lv_obj_t *bar = lv_obj_create(grp);
  lv_obj_remove_style_all(bar);
  lv_obj_set_style_bg_color(bar, lv_color_hex(0x1ea7e8), 0);
  lv_obj_set_style_bg_opa(bar, LV_OPA_COVER, 0);
  lv_obj_set_size(bar, 0, 4);
  lv_obj_set_align(bar, LV_ALIGN_CENTER);
  lv_obj_set_y(bar, ih / 2 + 40);

  lv_anim_t a;
  lv_anim_init(&a);
  lv_anim_set_var(&a, grp);
  lv_anim_set_exec_cb(&a, splash_opa_cb);
  lv_anim_set_values(&a, 0, 255);
  lv_anim_set_duration(&a, SPLASH_IN_MS);
  lv_anim_start(&a);

  lv_anim_init(&a);
  lv_anim_set_var(&a, bar);
  lv_anim_set_exec_cb(&a, splash_bar_cb);
  lv_anim_set_values(&a, 0, iw);
  lv_anim_set_delay(&a, 300);
  lv_anim_set_duration(&a, 1100);
  lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
  lv_anim_start(&a);

  lv_anim_init(&a);
  lv_anim_set_var(&a, cover);
  lv_anim_set_exec_cb(&a, splash_opa_cb);
  lv_anim_set_values(&a, 255, 0);
  lv_anim_set_delay(&a, SPLASH_IN_MS + SPLASH_HOLD_MS);
  lv_anim_set_duration(&a, SPLASH_OUT_MS);
  lv_anim_set_completed_cb(&a, splash_done_cb);
  lv_anim_start(&a);
}

static void ui_task(void *arg)
{
  (void)arg;
  lv_display_t *disp = lvgl_start();

  // The layout structure is ~20 KB: on the heap, not on the task's stack.
  lnd_layout_t *layout = malloc(sizeof(*layout));
  configASSERT(layout != NULL);
  uint32_t layout_gen = lnd_layout_generation();
  uint32_t pdm_gen = lnd_pdm_generation();
  lnd_display_settings_t shown_units;
  lnd_settings_get_display(&shown_units);
  lnd_layout_copy(layout);
  lvgl_port_lock(0);
  lnd_screens_rebuild(layout);
  int saved_screen = last_screen_load();
  if (saved_screen > 0 && saved_screen < layout->count)
  {
    lnd_screens_select(layout, saved_screen);
  }
  else
  {
    saved_screen = 0;
  }
  int pending_screen = saved_screen;
  int64_t pending_since_ms = 0;
  lnd_fps_overlay_start(disp);
  lnd_overlay_init();
  splash_start();
  lvgl_port_unlock();
  vTaskDelay(pdMS_TO_TICKS(120));  // lets the first frame (the splash, still transparent) reach the panel
  lnd_board_backlight_on();

  ESP_LOGI(TAG, "UI task started (LVGL %d.%d.%d, %dx%d, direct mode, %d frame buffers)", LVGL_VERSION_MAJOR,
           LVGL_VERSION_MINOR, LVGL_VERSION_PATCH, (int)LND_LCD_WIDTH, (int)LND_LCD_HEIGHT, (int)LND_LCD_NUM_FBS);

  TickType_t last = xTaskGetTickCount();
  int64_t last_overlay_ms = 0;
  while (1)
  {
    vTaskDelayUntil(&last, pdMS_TO_TICKS(LND_UI_TASK_PERIOD_MS));

    const int64_t now_ms = esp_timer_get_time() / 1000;
    lnd_signal_sim_step((uint32_t)now_ms);  // only while the demo is on

    lnd_display_settings_t units;
    lnd_settings_get_display(&units);
    const bool units_changed = lnd_units_differ(&units, &shown_units);
    shown_units = units;
    const uint32_t gen = lnd_layout_generation();
    if (gen != layout_gen || units_changed || pdm_gen != lnd_pdm_generation())
    {
      layout_gen = gen;
      pdm_gen = lnd_pdm_generation();
      lnd_layout_copy(layout);
      lvgl_port_lock(0);
      lnd_screens_rebuild(layout);
      lvgl_port_unlock();
    }

    const int step = atomic_exchange(&s_screen_step, 0);
    if (step != 0 && layout->count > 1)
    {
      lvgl_port_lock(0);
      lnd_screens_select(layout, lnd_screens_current() + step);
      lvgl_port_unlock();
      char msg[40];
      snprintf(msg, sizeof(msg), "Screen %d / %d", lnd_screens_current() + 1, (int)layout->count);
      lnd_ui_toast(msg);
    }

    {
      const int cur = lnd_screens_current();
      if (cur == saved_screen)
      {
        pending_screen = cur;
      }
      else if (cur != pending_screen)
      {
        pending_screen = cur;
        pending_since_ms = now_ms;
      }
      else if (now_ms - pending_since_ms >= LAST_SCREEN_SAVE_DELAY_MS)
      {
        last_screen_save(cur);
        saved_screen = cur;
      }
    }

    if (atomic_exchange(&s_tap_pending, false))
    {
      lvgl_port_lock(0);
      lnd_screens_tap(atomic_load(&s_tap_x), atomic_load(&s_tap_y));
      lvgl_port_unlock();
    }

    lvgl_port_lock(0);
    lnd_screens_update();
    if (now_ms - last_overlay_ms >= OVERLAY_PERIOD_MS)
    {
      last_overlay_ms = now_ms;
      lnd_overlay_update();
    }
    lvgl_port_unlock();
  }
}

void lnd_ui_screen_step(int delta)
{
  atomic_fetch_add(&s_screen_step, delta);
}

void lnd_ui_tap(int x, int y)
{
  atomic_store(&s_tap_x, x);
  atomic_store(&s_tap_y, y);
  atomic_store(&s_tap_pending, true);
}

void lnd_ui_task_start(void)
{
  BaseType_t ok = xTaskCreatePinnedToCore(ui_task, "ui_task", LND_UI_TASK_STACK, NULL, LND_UI_TASK_PRIORITY, NULL,
                                          LND_UI_TASK_CORE);
  configASSERT(ok == pdPASS);
}
