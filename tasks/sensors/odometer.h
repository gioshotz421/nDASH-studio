#pragma once
#include <stdbool.h>
#include <stdint.h>

// Trip and total odometer, worked out from the dash's own speed signal ("speed", mph) so that it agrees with the speedometer.
// Signals: "odo_total" and "odo_trip", in miles. The total is kept in flash (every half mile and when the car has stopped), the
// trip too. The layout can set the total ("odo": {"miles": 118484.3, "rev": 3}): it is taken once per "rev" number, so sending
// a face again does not overwrite the running odometer.

void lnd_odo_init(void);  // reads the saved values, creates the signals. Call once from the sensors task.

// Call every few tens of milliseconds. mph: the speed signal; speed_ok: it has a value; dt_s: seconds since the last call.
void lnd_odo_step(float mph, bool speed_ok, float dt_s);

// A layout asks for this total (once per rev). Applies it at the next step.
void lnd_odo_apply_layout(bool has, float miles, uint32_t rev);

// The trip goes back to zero (touch screen: five taps on the trip). Safe from any task.
void lnd_odo_reset_trip(void);

// Current values, for tests and status pages.
void lnd_odo_get(double *total, double *trip);
