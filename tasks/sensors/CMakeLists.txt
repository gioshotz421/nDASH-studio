idf_component_register(SRCS "sensors_task.c" "odometer.c"
                    INCLUDE_DIRS "."
                    REQUIRES freertos esp_timer board config signals
                    PRIV_REQUIRES esp_driver_i2c nvs_flash)
