#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "odometer.h"

// stand-ins for the signal table
static float sig_val[4]; static int nsig;
static const char *sig_name[4];
int lnd_signal_id(const char *n) { for (int i = 0; i < nsig; i++) if (!strcmp(sig_name[i], n)) return i; sig_name[nsig] = n; return nsig++; }
void lnd_signal_set(int id, float v) { sig_val[id] = v; }

static void drive(float mph, float seconds) { for (float t = 0; t < seconds; t += 0.05f) lnd_odo_step(mph, true, 0.05f); }

int main(void) {
  lnd_odo_init();
  double tot, trip;
  lnd_odo_get(&tot, &trip); assert(tot == 0 && trip == 0);
  lnd_odo_apply_layout(true, 118484.0f, 1); lnd_odo_step(0, true, 0.05f);
  lnd_odo_get(&tot, &trip); assert(fabs(tot - 118484.0) < 1e-6); printf("set total from the layout: %.1f\n", tot);
  drive(60.0f, 120.0f);                                   // one minute at 60 mph is a mile: two minutes, two miles
  lnd_odo_get(&tot, &trip); printf("after 2 min at 60 mph: total %.3f trip %.3f\n", tot, trip);
  assert(fabs(tot - 118486.0) < 0.01 && fabs(trip - 2.0) < 0.01);
  assert(fabs(sig_val[0] - 118486.0f) < 0.1f && fabs(sig_val[1] - 2.0f) < 0.01f); printf("signals follow\n");
  lnd_odo_apply_layout(true, 5.0f, 1); drive(0, 1);      // the same rev again: ignored
  lnd_odo_get(&tot, &trip); assert(tot > 118485.9); printf("same rev ignored\n");
  lnd_odo_apply_layout(true, 200.0f, 2); drive(0, 1);    // a new rev: taken, the trip stays
  lnd_odo_get(&tot, &trip); assert(fabs(tot - 200.0) < 1e-6 && fabs(trip - 2.0) < 0.01); printf("new rev taken, trip kept\n");
  lnd_odo_reset_trip(); drive(0, 1);
  lnd_odo_get(&tot, &trip); assert(trip == 0 && tot > 199.9); printf("trip reset keeps the total\n");
  drive(0.2f, 60.0f); lnd_odo_get(&tot, &trip); assert(trip == 0); printf("speed noise below 0.5 mph ignored\n");
  lnd_odo_step(60.0f, false, 0.05f); lnd_odo_get(&tot, &trip); assert(trip == 0); printf("no speed signal: nothing added\n");
  lnd_odo_step(60.0f, true, 5.0f); lnd_odo_get(&tot, &trip); assert(trip == 0); printf("a long gap is not integrated\n");
  drive(100.0f, 36.0f);                                   // one mile at 100 mph
  lnd_odo_get(&tot, &trip); assert(fabs(trip - 1.0) < 0.01); printf("100 mph for 36 s = 1 mile\n");
  printf("odometer checks passed\n");
  return 0;
}
