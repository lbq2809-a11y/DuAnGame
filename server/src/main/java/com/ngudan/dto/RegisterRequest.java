package com.ngudan.dto;

public record RegisterRequest(
        String username,
        String password,
        String displayName,
        String boatCode
) {}
