#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

// Sensors the dash computes itself:
//  - fuel level: an ADS1115 (I2C 0x48) input A3 reads the fuel sender; a 1..3 point calibration
//    turns the voltage into a percentage (signal "fuel_level");
//  - gear: worked out from the "rpm" and "speed" signals and the layout's gear settings (signal "gear").
void lnd_sensors_task_start(void);

#define LND_FUEL_SLOTS 3  // empty, half, full

typedef struct {
  bool set;
  float volts;  // at the ADS1115 input
  float pct;    // fuel level the point stands for, 0..100
} lnd_fuel_point_t;

typedef struct {
  bool present;      // the ADS1115 answers
  bool sensor_ok;    // the voltage is inside the usable range (no open or shorted wire)
  float volts;       // smoothed (slow: what the gauge follows)
  float volts_fast;  // lightly smoothed, for the calibration page and "capture"
  bool calibrated;   // at least two usable points
  float pct;         // the gauge value (valid when calibrated and sensor_ok)
  float tank_gal;
  float pullup_ohm;  // converts typed ohms to volts (circuit 6 of the wiring guide)
  lnd_fuel_point_t slots[LND_FUEL_SLOTS];
} lnd_fuel_status_t;

void lnd_fuel_get_status(lnd_fuel_status_t *out);

// Stores a point. capture: take the current (fast) voltage, else use volts. pct is what the fuel
// level is at this point. ESP_ERR_INVALID_STATE: the points would not rise or fall steadily
// (the new point is refused). ESP_ERR_INVALID_ARG: a bad slot, volts or percentage.
esp_err_t lnd_fuel_set_point(int slot, bool capture, float volts, float pct);
esp_err_t lnd_fuel_clear_point(int slot);
void lnd_fuel_clear_all(void);
void lnd_fuel_set_tank(float gallons);
void lnd_fuel_set_pullup(float ohms);
