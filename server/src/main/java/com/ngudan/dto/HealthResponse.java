package com.ngudan.dto;

import java.time.Instant;

public record HealthResponse(
        String status,
        String postgres,
        String redis,
        Instant timestamp
) {}
