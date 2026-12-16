package com.ngudan.service;

import jakarta.enterprise.context.ApplicationScoped;
import java.util.concurrent.ThreadLocalRandom;

/**
 * Shared authoritative World Clock & Offshore Weather state (Step 6B.7).
 * Driven directly by WorldRoomRegistry's daemon 10Hz loop & on-demand snapshots
 * so timeOfDay and storm cycles never stall or drift.
 */
@ApplicationScoped
public class WorldClockService {

    /** 1 full in-game day (24h) = 12 real minutes (720 seconds), matching Client. */
    private static final double HOURS_PER_SECOND = 24.0 / 720.0;
    private static final double STORM_FORECAST_LEAD_SEC = 45.0;

    private double timeOfDay = 17.25; // 17:15 approaching sunset -> night fishing
    private String weather = "BREEZY";
    private String weatherNext = "BREEZY";
    private double stormWarningSec = 0.0;

    private boolean pendingStorm = false;
    private double cycleElapsedSec = 0.0;
    private double nextCycleIntervalSec = 210.0; // ~3.5 minutes initial weather hold
    private long lastTickNanos = System.nanoTime();

    public record WorldEnvironmentSnapshot(
            double timeOfDay,
            String weather,
            String weatherNext,
            double stormWarningSec
    ) {}

    /** Advances clock & weather smoothly by exact elapsed wall-clock nanos and returns immutable snapshot. */
    public synchronized WorldEnvironmentSnapshot advanceAndSnapshot() {
        long now = System.nanoTime();
        double dt = Math.min(Math.max((now - lastTickNanos) / 1_000_000_000.0, 0.0), 5.0);
        lastTickNanos = now;

        if (dt > 0.0) {
            timeOfDay = (timeOfDay + HOURS_PER_SECOND * dt) % 24.0;
            if (timeOfDay < 0.0) {
                timeOfDay += 24.0;
            }

            if (pendingStorm) {
                stormWarningSec = Math.max(0.0, stormWarningSec - dt);
                if (stormWarningSec <= 0.0) {
                    pendingStorm = false;
                    weather = "STORM";
                    weatherNext = "STORM";
                    cycleElapsedSec = 0.0;
                    nextCycleIntervalSec = 140.0 + ThreadLocalRandom.current().nextDouble(70.0);
                }
            } else {
                cycleElapsedSec += dt;
                if (cycleElapsedSec >= nextCycleIntervalSec) {
                    cycleElapsedSec = 0.0;
                    nextCycleIntervalSec = 185.0 + ThreadLocalRandom.current().nextDouble(115.0);

                    String next = pickNextWeather(weather);
                    if ("STORM".equals(next) && !"STORM".equals(weather)) {
                        pendingStorm = true;
                        weatherNext = "STORM";
                        stormWarningSec = STORM_FORECAST_LEAD_SEC;
                    } else {
                        weather = next;
                        weatherNext = next;
                    }
                }
            }
        }

        return new WorldEnvironmentSnapshot(timeOfDay, weather, weatherNext, stormWarningSec);
    }

    private String pickNextWeather(String current) {
        double roll = ThreadLocalRandom.current().nextDouble();
        String candidate;
        if (roll < 0.32) {
            candidate = "CALM";
        } else if (roll < 0.68) {
            candidate = "BREEZY";
        } else if (roll < 0.86) {
            candidate = "RAIN";
        } else {
            candidate = "STORM";
        }
        if (candidate.equals(current)) {
            return "BREEZY".equals(current) ? "CALM" : "BREEZY";
        }
        return candidate;
    }
}
