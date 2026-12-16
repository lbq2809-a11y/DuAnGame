package com.ngudan.entity;

import io.quarkus.hibernate.orm.panache.PanacheEntityBase;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.OneToOne;
import jakarta.persistence.Table;
import java.time.Instant;

@Entity
@Table(
        name = "player_saves",
        indexes = {
                @Index(name = "idx_player_saves_player_id", columnList = "player_id", unique = true),
                @Index(name = "idx_player_saves_money", columnList = "money"),
                @Index(name = "idx_player_saves_total_fish", columnList = "total_fish_caught_kg")
        }
)
public class PlayerSaveEntity extends PanacheEntityBase {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    public Long id;

    @OneToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "player_id", nullable = false, unique = true)
    public PlayerEntity player;

    @Column(name = "save_json", nullable = false, columnDefinition = "TEXT")
    public String saveJson;

    @Column(nullable = false)
    public long money;

    @Column(name = "total_fish_caught_kg", nullable = false)
    public double totalFishCaughtKg;

    @Column(name = "updated_at", nullable = false)
    public Instant updatedAt;

    public static PlayerSaveEntity findByPlayerId(Long playerId) {
        return find("player.id", playerId).firstResult();
    }
}
