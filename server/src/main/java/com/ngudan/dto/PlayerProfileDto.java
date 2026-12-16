package com.ngudan.dto;

import com.ngudan.entity.PlayerEntity;

public record PlayerProfileDto(
        Long id,
        String username,
        String displayName,
        String boatCode
) {
    public static PlayerProfileDto from(PlayerEntity entity) {
        return new PlayerProfileDto(
                entity.id,
                entity.username,
                entity.displayName,
                entity.boatCode
        );
    }
}
