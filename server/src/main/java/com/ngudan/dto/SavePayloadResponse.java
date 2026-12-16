package com.ngudan.dto;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Instant;

public record SavePayloadResponse(
        PlayerProfileDto player,
        JsonNode save,
        Instant updatedAt
) {}
