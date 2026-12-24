package com.ngudan.ws;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;

/**
 * Tolerant JSON DTO for incoming WebSocket messages (STATE / HORN / PING) from Frontend clients.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public class ClientStateMessage {
    public String type;

    public Double x;
    public Double z;
    public Double yaw;
    public Double speed;
    public Double throttle;
    public Double rudder;

    public Boolean lightOn;
    public Integer lightsLevel;
    public Integer radarLevel;

    public String netState;
    public List<List<Double>> netPoints;

    public Boolean hornActive;
    public Boolean active;
    public Boolean towingActive;
}
