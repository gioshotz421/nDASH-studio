#include "ui_gauges.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Nothing here draws with transparency: the track, the fading trail and the glow are colours
// blended against the widget's background colour, so overlapping pieces never double up.

#define PI_F 3.14159265f
#define FRAC_STEPS 200  // the fill moves in steps of 1/200 of the scale

static uint32_t lerp24(uint32_t a, uint32_t b, float t)
{
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  uint32_t r = 0;
  for (int s = 16; s >= 0; s -= 8)
  {
    const float x = (float)((a >> s) & 0xFF) * (1.0f - t) + (float)((b >> s) & 0xFF) * t;
    r |= ((uint32_t)(x + 0.5f) & 0xFF) << s;
  }
  return r;
}

static float clamp01(float x)
{
  return x < 0 ? 0 : (x > 1 ? 1 : x);
}

// ---------------------------------------------------------------------------------------------
// Primitives (all coordinates are floats relative to the object's top-left corner)
// ---------------------------------------------------------------------------------------------
typedef struct {
  lv_layer_t *layer;
  int32_t ox, oy;
} pen_t;

static void p_rect(const pen_t *pen, float x1, float y1, float x2, float y2, uint32_t color, int32_t radius)
{
  lv_draw_rect_dsc_t d;
  lv_draw_rect_dsc_init(&d);
  d.bg_color = lv_color_hex(color);
  d.bg_opa = LV_OPA_COVER;
  d.radius = radius;
  lv_area_t a;
  a.x1 = pen->ox + (int32_t)floorf(x1);
  a.y1 = pen->oy + (int32_t)floorf(y1);
  a.x2 = pen->ox + (int32_t)ceilf(x2) - 1;
  a.y2 = pen->oy + (int32_t)ceilf(y2) - 1;
  if (a.x2 < a.x1) a.x2 = a.x1;
  if (a.y2 < a.y1) a.y2 = a.y1;
  lv_draw_rect(pen->layer, &d, &a);
}

// A triangle grown by `grow` px about its centre, so that neighbouring pieces overlap and no
// background shows through the anti-aliased seam.
static void p_tri(const pen_t *pen, float x0, float y0, float x1, float y1, float x2, float y2, uint32_t color)
{
  const float cx = (x0 + x1 + x2) / 3.0f, cy = (y0 + y1 + y2) / 3.0f;
  float v[3][2] = {{x0, y0}, {x1, y1}, {x2, y2}};
  lv_draw_triangle_dsc_t d;
  lv_draw_triangle_dsc_init(&d);
  d.color = lv_color_hex(color);
  d.opa = LV_OPA_COVER;
  for (int i = 0; i < 3; i++)
  {
    float dx = v[i][0] - cx, dy = v[i][1] - cy;
    const float len = sqrtf(dx * dx + dy * dy);
    if (len > 0.001f)
    {
      v[i][0] += dx / len * 1.0f;
      v[i][1] += dy / len * 1.0f;
    }
    d.p[i].x = (lv_value_precise_t)(pen->ox + v[i][0]);
    d.p[i].y = (lv_value_precise_t)(pen->oy + v[i][1]);
  }
  lv_draw_triangle(pen->layer, &d);
}

static void p_line(const pen_t *pen, float x1, float y1, float x2, float y2, int w, uint32_t color, bool round)
{
  lv_draw_line_dsc_t d;
  lv_draw_line_dsc_init(&d);
  d.color = lv_color_hex(color);
  d.opa = LV_OPA_COVER;
  d.width = w;
  d.round_start = d.round_end = round;
  d.p1.x = (lv_value_precise_t)(pen->ox + x1);
  d.p1.y = (lv_value_precise_t)(pen->oy + y1);
  d.p2.x = (lv_value_precise_t)(pen->ox + x2);
  d.p2.y = (lv_value_precise_t)(pen->oy + y2);
  lv_draw_line(pen->layer, &d);
}

static void p_ring(const pen_t *pen, float cx, float cy, float r_out, float width, uint32_t color)
{
  lv_draw_arc_dsc_t d;
  lv_draw_arc_dsc_init(&d);
  d.color = lv_color_hex(color);
  d.opa = LV_OPA_COVER;
  d.width = (int32_t)ceilf(width);
  d.radius = (uint16_t)r_out;
  d.start_angle = 0;
  d.end_angle = 360;
  d.center.x = pen->ox + (int32_t)cx;
  d.center.y = pen->oy + (int32_t)cy;
  lv_draw_arc(pen->layer, &d);
}

// ---------------------------------------------------------------------------------------------
// Sweep
// ---------------------------------------------------------------------------------------------
struct ui_sweep {
  lnd_sweep_t cfg;
  uint32_t glow, bg, mark_col;
  float lo, hi, w, h;
  float frac, red_frac;  // fill fraction now, red zone start (1 = none)
  int32_t key;           // quantised fraction last drawn
  bool ok_shown;
  lv_obj_t *obj;
  lv_obj_t *cv;          // ring: the number in the middle
  int cv_val;
};

static bool straight(int style)
{
  return style == LND_SWEEP_BAR || style == LND_SWEEP_BLOCKS || style == LND_SWEEP_SPLIT;
}

// The two ends of the scale at p (0..1): out[0..1] outer point, out[2..3] inner point.
static void geo(const ui_sweep_t *s, float p, float out[4])
{
  const float w = s->w, h = s->h;
  const float x0 = w * 0.035f, W = w * 0.93f;
  switch (s->cfg.style)
  {
  case LND_SWEEP_BAR:
  case LND_SWEEP_BLOCKS:
  {
    const bool bl = s->cfg.style == LND_SWEEP_BLOCKS;
    out[0] = out[2] = x0 + W * p;
    out[1] = h * (bl ? 0.08f : 0.12f);
    out[3] = h * (bl ? 0.72f : 0.66f);
    break;
  }
  case LND_SWEEP_RAMP:
    out[0] = out[2] = x0 + W * p;
    out[1] = h * (0.6f - 0.56f * p * p);
    out[3] = h * 0.76f;
    break;
  case LND_SWEEP_HOCKEY:
  {
    const float k0 = 0.42f;
    if (p < k0)
    {
      const float t = p / k0, u = 1.0f - t;
      const float O[4][2] = {{w * .015f, h * .82f}, {w * .14f, h * .18f}, {w * .17f, h * .07f}, {w * .42f, h * .06f}};
      const float I[4][2] = {{w * .065f, h * .82f}, {w * .17f, h * .42f}, {w * .22f, h * .40f}, {w * .42f, h * .39f}};
      const float c0 = u * u * u, c1 = 3 * u * u * t, c2 = 3 * u * t * t, c3 = t * t * t;
      for (int j = 0; j < 2; j++)
      {
        out[j] = c0 * O[0][j] + c1 * O[1][j] + c2 * O[2][j] + c3 * O[3][j];
        out[2 + j] = c0 * I[0][j] + c1 * I[1][j] + c2 * I[2][j] + c3 * I[3][j];
      }
    }
    else
    {
      const float q = (p - k0) / (1.0f - k0);
      out[0] = out[2] = w * (0.42f + 0.565f * q);
      out[1] = h * (0.06f - 0.03f * q);
      out[3] = h * 0.39f;
    }
    break;
  }
  case LND_SWEEP_RING:
  {
    const float R = fminf(w, h) * 0.485f, cx = w / 2, cy = h / 2;
    const float q = (135.0f + 270.0f * p) * PI_F / 180.0f;
    out[0] = cx + R * cosf(q);
    out[1] = cy + R * sinf(q);
    out[2] = cx + R * 0.74f * cosf(q);
    out[3] = cy + R * 0.74f * sinf(q);
    break;
  }
  default:  // curve, arch
  {
    const float rx = w * 0.48f, ry = h * 1.05f, cy = h * 1.25f, a0 = 0.39f;
    const float bw = h * (s->cfg.style == LND_SWEEP_ARCH ? 0.2f : 0.14f);
    const float q = PI_F + a0 + (PI_F - 2 * a0) * p;
    out[0] = w / 2 + rx * cosf(q);
    out[1] = cy + ry * sinf(q);
    out[2] = w / 2 + (rx - bw) * cosf(q);
    out[3] = cy + (ry - bw) * sinf(q);
    break;
  }
  }
  if (s->cfg.rtl && s->cfg.style != LND_SWEEP_SPLIT)
  {
    out[0] = w - out[0];
    out[2] = w - out[2];
  }
}

// Split: side 0 is the left half, 1 the right; the fill grows from the edges to the centre
// (or from the centre outwards when rtl).
static void geo_split(const ui_sweep_t *s, int side, float p, float out[4])
{
  const float w = s->w, h = s->h, x0 = w * 0.035f, W = w * 0.93f, half = W / 2;
  const float q = s->cfg.rtl ? 1.0f - p : p;
  out[0] = out[2] = side ? x0 + W - half * q : x0 + half * q;
  out[1] = h * 0.12f;
  out[3] = h * 0.66f;
}

typedef void (*geo_fn)(const ui_sweep_t *, int, float, float[4]);

static void geo_main(const ui_sweep_t *s, int side, float p, float out[4])
{
  (void)side;
  geo(s, p, out);
}

// Fills the piece of the scale between p and q.
static void strip(const pen_t *pen, const ui_sweep_t *s, geo_fn g, int side, float p, float q, uint32_t color)
{
  if (q <= p)
  {
    return;
  }
  const bool flat = straight(s->cfg.style);
  const int m = flat ? 1 : (int)fmaxf(2.0f, ceilf((q - p) * 60.0f));
  float a[4], b[4];
  g(s, side, p, a);
  for (int k = 1; k <= m; k++)
  {
    g(s, side, p + (q - p) * (float)k / (float)m, b);
    if (flat || (fabsf(a[0] - a[2]) < 0.01f && fabsf(b[0] - b[2]) < 0.01f && fabsf(a[1] - b[1]) < 0.01f && fabsf(a[3] - b[3]) < 0.01f))
    {
      p_rect(pen, fminf(a[0], b[0]), fminf(a[1], b[1]), fmaxf(a[0], b[0]) + (flat ? 0.0f : 0.5f), fmaxf(a[3], b[3]), color, 0);
    }
    else
    {
      p_tri(pen, a[0], a[1], b[0], b[1], a[2], a[3], color);
      p_tri(pen, b[0], b[1], b[2], b[3], a[2], a[3], color);
    }
    memcpy(a, b, sizeof(a));
  }
}

static uint32_t grad_mix(const ui_sweep_t *s, float p)
{
  const float z = clamp01(p) * 5.0f;
  int k = (int)z;
  if (k > 4) k = 4;
  return lerp24(s->cfg.grad[k], s->cfg.grad[k + 1], z - (float)k);
}

// One half of the picture (the whole thing, or one side of "split").
static void lit(const pen_t *pen, const ui_sweep_t *s, geo_fn g, int side, float rr)
{
  const lnd_sweep_t *c = &s->cfg;
  const float f = s->frac;
  const uint32_t track = lerp24(s->bg, 0xFFFFFF, 0.08f);
  int discrete = 0;
  if (c->style == LND_SWEEP_BLOCKS) discrete = 30;
  if (c->style == LND_SWEEP_ARCH) discrete = 28;
  const bool gradient = c->fill == LND_FILL_GRAD;

  if (discrete)
  {
    const int n = discrete;
    for (int k = 0; k < n; k++)
    {
      const float p = (float)k / (float)n;
      const bool on = f > p, red = p + 0.5f / (float)n >= rr;
      uint32_t col;
      if (on)
      {
        col = gradient ? grad_mix(s, p) : (red ? c->red_color : s->glow);
        if (c->fill == LND_FILL_TRAIL)
        {
          float op = 1.0f - (f - p) * 1.6f;
          col = lerp24(s->bg, col, op < 0.08f ? 0.08f : op);
        }
      }
      else
      {
        col = red ? lerp24(s->bg, c->red_color, 0.25f) : lerp24(s->bg, 0xFFFFFF, 0.09f);
      }
      strip(pen, s, g, side, p + 0.12f / (float)n, p + 0.88f / (float)n, col);
    }
    return;
  }

  strip(pen, s, g, side, 0, 1, track);
  if (rr < 1.0f)
  {
    strip(pen, s, g, side, rr, 1, lerp24(track, c->red_color, 0.25f));
  }
  if (f <= 0.002f)
  {
    return;
  }
  if (c->fill == LND_FILL_SOLID)
  {
    strip(pen, s, g, side, 0, f, s->glow);
    return;
  }
  const int n = 32;
  for (int k = 0; k < n; k++)
  {
    const float p = f * (float)k / (float)n, q = f * (float)(k + 1) / (float)n;
    if (gradient)
    {
      strip(pen, s, g, side, p, fminf(f, q + 0.004f), grad_mix(s, (p + q) / 2));
    }
    else
    {
      strip(pen, s, g, side, p, q, lerp24(s->bg, s->glow, 0.95f * powf(((float)k + 0.5f) / (float)n, 1.8f)));
    }
  }
  if (c->fill == LND_FILL_TRAIL)
  {
    float e[4];
    g(s, side, f, e);
    p_line(pen, e[0], e[1], e[2], e[3], (int)fmaxf(3.0f, s->w * 0.006f), s->glow, false);
  }
}

static void sweep_draw(lv_event_t *e)
{
  ui_sweep_t *s = lv_event_get_user_data(e);
  lv_obj_t *obj = lv_event_get_target(e);
  lv_area_t a;
  lv_obj_get_coords(obj, &a);
  pen_t pen = {lv_event_get_layer(e), a.x1, a.y1};
  const lnd_sweep_t *c = &s->cfg;
  const float f = s->frac;

  if (c->style == LND_SWEEP_SPLIT)
  {
    const float rr = c->rtl ? 1.0f : s->red_frac;
    lit(&pen, s, geo_split, 0, rr);
    lit(&pen, s, geo_split, 1, rr);
    p_rect(&pen, s->w / 2 - 1, s->h * 0.06f, s->w / 2 + 1, s->h * 0.72f, s->mark_col, 0);
    return;
  }

  if (c->style == LND_SWEEP_RING)
  {
    // glow: concentric bands, the strength follows the radius (as the Studio's radial gradient)
    const float R = fminf(s->w, s->h) * 0.5f, cx = s->w / 2, cy = s->h / 2;
    const int bands = 24;
    for (int b = 0; b < bands; b++)
    {
      const float r1 = R * (1.0f - (float)b / (float)bands), r0 = R * (1.0f - (float)(b + 1) / (float)bands);
      const float t = (r0 + r1) / 2 / R;  // 1 outside .. 0 centre
      float al;
      if (t > 0.7f) al = (0.3f + 0.35f * f) * (1.0f - t) / 0.3f;
      else if (t > 0.25f) al = 0.05f + (0.3f + 0.35f * f - 0.05f) * (t - 0.25f) / 0.45f;
      else al = 0.05f;
      p_ring(&pen, cx, cy, r1, r1 - r0 + 1, lerp24(s->bg, s->glow, al));
    }
  }

  lit(&pen, s, geo_main, 0, s->red_frac);

  if (c->style == LND_SWEEP_HOCKEY)
  {
    for (float p = s->red_frac; p < 1.0f; p += 0.012f)
    {
      float e2[4];
      geo(s, p, e2);
      p_line(&pen, e2[0], e2[1], e2[2], e2[3], 2, lerp24(s->bg, c->red_color, 0.75f), false);
    }
  }
  if (c->style != LND_SWEEP_BLOCKS && c->style != LND_SWEEP_ARCH && c->mark_step > 0)
  {
    for (float x = s->lo; x <= s->hi + 0.01f; x += c->mark_step)
    {
      const float p = clamp01((x - s->lo) / (s->hi - s->lo));
      float e2[4];
      geo(s, p, e2);
      const bool red = c->red_from > 0 && x >= c->red_from;
      p_line(&pen, e2[0], e2[1], e2[2], e2[3], 2, lerp24(s->bg, red ? c->red_color : s->mark_col, 0.55f), false);
    }
  }
  if (c->style == LND_SWEEP_RING)
  {
    float e2[4];
    geo(s, f, e2);
    const float R = fminf(s->w, s->h) * 0.485f, cx = s->w / 2, cy = s->h / 2;
    const uint32_t nc = c->fill == LND_FILL_GRAD ? grad_mix(s, f) : 0xFF4B3A;
    p_line(&pen, cx + (e2[0] - cx) * 0.48f, cy + (e2[1] - cy) * 0.48f, e2[0], e2[1], (int)fmaxf(2.0f, R * 0.035f), nc, true);
  }
}

static void sweep_delete(lv_event_t *e)
{
  free(lv_event_get_user_data(e));
}

static void mark_label(lv_obj_t *parent, const lv_font_t *font, uint32_t color, const char *text, float x, float baseline, lv_text_align_t al, int32_t ox, int32_t oy)
{
  lv_obj_t *l = lv_label_create(parent);
  lv_obj_remove_style_all(l);
  lv_obj_set_style_text_font(l, font, 0);
  lv_obj_set_style_text_color(l, lv_color_hex(color), 0);
  lv_obj_set_style_text_align(l, al, 0);
  lv_label_set_text(l, text);
  const int32_t bw = 120;
  lv_obj_set_width(l, bw);
  const int32_t top = (int32_t)baseline - (font->line_height - font->base_line);
  int32_t left = (int32_t)x - bw / 2;
  if (al == LV_TEXT_ALIGN_LEFT) left = (int32_t)x;
  if (al == LV_TEXT_ALIGN_RIGHT) left = (int32_t)x - bw;
  lv_obj_set_pos(l, ox + left, oy + top);
}

static void fmt_mark(char *buf, size_t n, float v)
{
  snprintf(buf, n, "%.1f", (double)v);
  const size_t len = strlen(buf);
  if (len > 2 && buf[len - 1] == '0' && buf[len - 2] == '.')
  {
    buf[len - 2] = '\0';
  }
}

ui_sweep_t *ui_sweep_create(lv_obj_t *parent, const lnd_widget_t *c, float lo, float hi, const lv_font_t *mark_font, const lv_font_t *cv_font)
{
  ui_sweep_t *s = calloc(1, sizeof(*s));
  if (s == NULL)
  {
    return NULL;
  }
  s->cfg = c->sweep;
  s->w = (float)c->w;
  s->h = (float)c->h;
  s->lo = lo;
  s->hi = hi > lo ? hi : lo + 1;
  s->bg = c->bg_color;
  s->mark_col = c->sweep.mark_color;
  s->glow = c->color;
  s->red_frac = c->sweep.red_from > 0 ? clamp01((c->sweep.red_from - s->lo) / (s->hi - s->lo)) : 1.0f;
  s->key = -1;

  lv_obj_t *o = lv_obj_create(parent);
  lv_obj_remove_style_all(o);
  lv_obj_set_scrollable(o, false);
  lv_obj_set_clickable(o, false);
  lv_obj_set_size(o, c->w, c->h);
  lv_obj_set_pos(o, c->x, c->y);
  lv_obj_set_style_bg_color(o, lv_color_hex(c->bg_color), 0);
  lv_obj_set_style_bg_opa(o, LV_OPA_COVER, 0);
  lv_obj_add_event_cb(o, sweep_draw, LV_EVENT_DRAW_MAIN, s);
  lv_obj_add_event_cb(o, sweep_delete, LV_EVENT_DELETE, s);
  s->obj = o;

  // scale marks
  const lnd_sweep_t *sw = &c->sweep;
  if (mark_font != NULL && sw->mark_step > 0)
  {
    const float w = s->w, h = s->h;
    const float x0 = w * 0.035f, W = w * 0.93f;
    char buf[12];
    if (sw->style == LND_SWEEP_SPLIT)
    {
      fmt_mark(buf, sizeof(buf), (sw->rtl ? s->hi : s->lo) / sw->mark_div);
      mark_label(parent, mark_font, sw->rtl ? sw->red_color : sw->mark_color, buf, x0, h * 0.96f, LV_TEXT_ALIGN_LEFT, c->x, c->y);
      mark_label(parent, mark_font, sw->rtl ? sw->red_color : sw->mark_color, buf, x0 + W, h * 0.96f, LV_TEXT_ALIGN_RIGHT, c->x, c->y);
      fmt_mark(buf, sizeof(buf), (sw->rtl ? s->lo : s->hi) / sw->mark_div);
      mark_label(parent, mark_font, sw->rtl ? sw->mark_color : sw->red_color, buf, w / 2, h * 0.96f, LV_TEXT_ALIGN_CENTER, c->x, c->y);
    }
    else
    {
      for (float x = s->lo; x <= s->hi + 0.01f; x += sw->mark_step)
      {
        const float p = clamp01((x - s->lo) / (s->hi - s->lo));
        float e[4], lx, ly;
        geo(s, p, e);
        const float fh = (float)mark_font->line_height;
        switch (sw->style)
        {
        case LND_SWEEP_HOCKEY:
        {
          const float k0 = 0.42f;
          lx = e[2] + (sw->rtl ? -1.0f : 1.0f) * w * 0.02f * (1.0f - fminf(1.0f, p / k0));
          ly = fminf(h * 0.97f, e[3] + fh * 0.8f * 1.15f);
          break;
        }
        case LND_SWEEP_RING:
        {
          const float R = fminf(w, h) * 0.485f, cx = w / 2, cy = h / 2;
          const float q = (135.0f + 270.0f * p) * PI_F / 180.0f;
          lx = cx + R * 0.62f * cosf(q);
          if (sw->rtl) lx = w - lx;
          ly = cy + R * 0.62f * sinf(q) + fh * 0.8f * 0.35f;
          break;
        }
        case LND_SWEEP_CURVE:
        case LND_SWEEP_ARCH:
        {
          const float rx = w * 0.48f, ry = h * 1.05f, cy = h * 1.25f, a0 = 0.39f, bw = h * (sw->style == LND_SWEEP_ARCH ? 0.2f : 0.14f);
          const float d = bw + h * 0.14f, q = PI_F + a0 + (PI_F - 2 * a0) * p;
          lx = w / 2 + (rx - d) * cosf(q);
          if (sw->rtl) lx = w - lx;
          ly = fminf(h * 0.97f, cy + (ry - d) * sinf(q) + h * 0.045f);
          break;
        }
        default:  // bar, blocks, ramp
          lx = e[0];
          ly = h * 0.96f;
          if (sw->style == LND_SWEEP_RAMP) ly = h * 0.97f;
          break;
        }
        const bool red = sw->red_from > 0 && x >= sw->red_from;
        fmt_mark(buf, sizeof(buf), x / sw->mark_div);
        mark_label(parent, mark_font, red ? sw->red_color : sw->mark_color, buf, lx, ly, LV_TEXT_ALIGN_CENTER, c->x, c->y);
      }
    }
  }
  if (sw->style == LND_SWEEP_RING && cv_font != NULL && sw->cv_font[0] != '\0')
  {
    lv_obj_t *l = lv_label_create(parent);
    lv_obj_remove_style_all(l);
    lv_obj_set_style_text_font(l, cv_font, 0);
    lv_obj_set_style_text_color(l, lv_color_hex(sw->cv_color), 0);
    lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, 0);
    lv_label_set_text(l, "0");
    lv_obj_set_width(l, (int32_t)(fminf(s->w, s->h) * 0.6f));
    const float R = fminf(s->w, s->h) * 0.485f;
    lv_obj_set_pos(l, c->x + (int32_t)(s->w / 2 - fminf(s->w, s->h) * 0.3f), c->y + (int32_t)(s->h / 2 + R * 0.16f) - (cv_font->line_height - cv_font->base_line));
    s->cv = l;
    s->cv_val = -1;
  }
  return s;
}

void ui_sweep_set(ui_sweep_t *s, float value, bool ok)
{
  if (s == NULL)
  {
    return;
  }
  const float f = ok ? clamp01((value - s->lo) / (s->hi - s->lo)) : 0.0f;
  const int32_t key = (int32_t)(f * FRAC_STEPS + 0.5f);
  if (s->cv != NULL)
  {
    const int v = ok ? (int)(value / 10.0f + 0.5f) * 10 : -1;
    if (v != s->cv_val)
    {
      s->cv_val = v;
      char buf[12];
      if (ok) snprintf(buf, sizeof(buf), "%d", v);
      else snprintf(buf, sizeof(buf), "--");
      lv_label_set_text(s->cv, buf);
    }
  }
  if (key == s->key)
  {
    return;
  }
  s->key = key;
  s->frac = (float)key / FRAC_STEPS;
  lv_obj_invalidate(s->obj);
}

// ---------------------------------------------------------------------------------------------
// Shift lights
// ---------------------------------------------------------------------------------------------
struct ui_lights {
  lnd_lights_t cfg;
  float w, h;
  uint32_t lit;      // bit k: lamp k lit
  bool flash;
  uint32_t key;
  bool have_key;
  lv_obj_t *obj;
};

static void lights_draw(lv_event_t *e)
{
  ui_lights_t *l = lv_event_get_user_data(e);
  lv_obj_t *obj = lv_event_get_target(e);
  lv_area_t a;
  lv_obj_get_coords(obj, &a);
  pen_t pen = {lv_event_get_layer(e), a.x1, a.y1};
  const lnd_lights_t *c = &l->cfg;
  const int n = c->count;
  const float w = l->w, h = l->h, cw = w / (float)n;
  const int half = (n + 1) / 2;
  for (int k = 0; k < n; k++)
  {
    const int st = c->look == LND_LOOK_CENTER ? (k < n - 1 - k ? k : n - 1 - k) : k;
    const int tot = c->look == LND_LOOK_CENTER ? half : n;
    const float p = (float)st / (float)tot;
    const bool on = (l->lit >> k) & 1u;
    uint32_t col = c->off_color;
    if (on)
    {
      col = l->flash ? c->pal[3] : c->pal[p < 0.42f ? 0 : (p < 0.75f ? 1 : 2)];
    }
    const float cx = cw * ((float)k + 0.5f);
    switch (c->look)
    {
    case LND_LOOK_DOTS:
    case LND_LOOK_CENTER:
    {
      const float r = fminf(h * 0.42f, cw * 0.4f);
      p_rect(&pen, cx - r, h / 2 - r, cx + r, h / 2 + r, col, LV_RADIUS_CIRCLE);
      break;
    }
    case LND_LOOK_SQUARES:
    {
      const float d = fminf(h * 0.84f, cw * 0.8f);
      p_rect(&pen, cx - d / 2, (h - d) / 2, cx + d / 2, (h + d) / 2, col, (int32_t)(d * 0.15f));
      break;
    }
    case LND_LOOK_PILLS:
    {
      const float ph = fminf(h * 0.6f, cw * 0.55f);
      p_rect(&pen, cx - cw * 0.44f, (h - ph) / 2, cx + cw * 0.44f, (h + ph) / 2, col, LV_RADIUS_CIRCLE);
      break;
    }
    case LND_LOOK_RISING:
    {
      const float bh = h * (0.3f + 0.64f * (float)k / (float)(n - 1));
      p_rect(&pen, cx - cw * 0.38f, h * 0.97f - bh, cx + cw * 0.38f, h * 0.97f, col, 3);
      break;
    }
    default:  // slants
    {
      const float sk = fminf(h * 0.35f, cw * 0.4f), x = cx - cw * 0.42f, ww = cw * 0.84f - sk;
      const float y1 = h * 0.1f, y2 = h * 0.9f;
      p_tri(&pen, x + sk, y1, x + sk + ww, y1, x + ww, y2, col);
      p_tri(&pen, x + sk, y1, x + ww, y2, x, y2, col);
      break;
    }
    }
  }
}

static void lights_delete(lv_event_t *e)
{
  free(lv_event_get_user_data(e));
}

ui_lights_t *ui_lights_create(lv_obj_t *parent, const lnd_widget_t *c)
{
  ui_lights_t *l = calloc(1, sizeof(*l));
  if (l == NULL)
  {
    return NULL;
  }
  l->cfg = c->lights;
  if (l->cfg.count < 4) l->cfg.count = 4;
  if (l->cfg.count > 24) l->cfg.count = 24;
  if (!(l->cfg.shift > l->cfg.start)) l->cfg.shift = l->cfg.start + 1.0f;
  l->w = (float)c->w;
  l->h = (float)c->h;
  lv_obj_t *o = lv_obj_create(parent);
  lv_obj_remove_style_all(o);
  lv_obj_set_scrollable(o, false);
  lv_obj_set_clickable(o, false);
  lv_obj_set_size(o, c->w, c->h);
  lv_obj_set_pos(o, c->x, c->y);
  lv_obj_add_event_cb(o, lights_draw, LV_EVENT_DRAW_MAIN, l);
  lv_obj_add_event_cb(o, lights_delete, LV_EVENT_DELETE, l);
  l->obj = o;
  return l;
}

void ui_lights_set(ui_lights_t *l, float v, bool ok, bool flash_phase)
{
  if (l == NULL)
  {
    return;
  }
  const lnd_lights_t *c = &l->cfg;
  const int n = c->count;
  const int half = (n + 1) / 2;
  const bool flash = ok && v >= c->shift;
  const bool off = flash && flash_phase;
  uint32_t lit = 0;
  for (int k = 0; ok && k < n; k++)
  {
    const int st = c->look == LND_LOOK_CENTER ? (k < n - 1 - k ? k : n - 1 - k) : k;
    const int tot = c->look == LND_LOOK_CENTER ? half : n;
    const float p = (float)st / (float)tot;
    const bool on = flash ? !off : v >= c->start + (c->shift - c->start) * p;
    if (on)
    {
      lit |= 1u << k;
    }
  }
  const uint32_t key = lit | (flash ? 0x80000000u : 0);
  if (l->have_key && key == l->key)
  {
    return;
  }
  l->have_key = true;
  l->key = key;
  l->lit = lit;
  l->flash = flash;
  lv_obj_invalidate(l->obj);
}
