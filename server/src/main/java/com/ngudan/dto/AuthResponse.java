package com.ngudan.dto;

import com.fasterxml.jackson.databind.JsonNode;

public record AuthResponse(
        String token,
        PlayerProfileDto player,
        JsonNode save
) {}
