#pragma once
// Shaped tach sweeps and shift lights, drawn with LVGL primitives. Pure LVGL (no ESP code), so it
// also builds in the desktop test harness. Both objects free their state when LVGL deletes them.
#include <stdbool.h>
#include "layout.h"
#include "lvgl.h"

typedef struct ui_sweep ui_sweep_t;
typedef struct ui_lights ui_lights_t;

// A sweep for the widget c (type LND_WIDGET_SWEEP), with its scale marks, on parent. lo..hi is the
// signal's range. Fonts may be NULL (no marks / no centre number).
ui_sweep_t *ui_sweep_create(lv_obj_t *parent, const lnd_widget_t *c, float lo, float hi, const lv_font_t *mark_font, const lv_font_t *cv_font);
// Shows value (ok = false: no data, drawn empty). Redraws only when the picture would change.
void ui_sweep_set(ui_sweep_t *s, float value, bool ok);

// Shift lights; flash_phase alternates (the caller's blink clock) while the value is above "shift".
ui_lights_t *ui_lights_create(lv_obj_t *parent, const lnd_widget_t *c);
void ui_lights_set(ui_lights_t *l, float value, bool ok, bool flash_phase);
