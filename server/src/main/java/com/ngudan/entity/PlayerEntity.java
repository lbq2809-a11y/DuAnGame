package com.ngudan.entity;

import io.quarkus.hibernate.orm.panache.PanacheEntityBase;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import java.time.Instant;

@Entity
@Table(
        name = "players",
        indexes = {
                @Index(name = "idx_players_username", columnList = "username", unique = true)
        }
)
public class PlayerEntity extends PanacheEntityBase {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    public Long id;

    @Column(nullable = false, unique = true, length = 24)
    public String username;

    @Column(name = "display_name", nullable = false, length = 40)
    public String displayName;

    @Column(name = "password_hash", nullable = false, length = 120)
    public String passwordHash;

    @Column(name = "boat_code", nullable = false, length = 20)
    public String boatCode;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt;

    @Column(name = "last_login_at", nullable = false)
    public Instant lastLoginAt;

    public static PlayerEntity findByUsername(String normalizedUsername) {
        return find("username", normalizedUsername).firstResult();
    }
}
