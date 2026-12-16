package com.ngudan.resource;

import com.fasterxml.jackson.databind.JsonNode;
import com.ngudan.dto.AuthResponse;
import com.ngudan.dto.ErrorResponse;
import com.ngudan.dto.LoginRequest;
import com.ngudan.dto.PlayerProfileDto;
import com.ngudan.dto.RegisterRequest;
import com.ngudan.entity.PlayerEntity;
import com.ngudan.entity.PlayerSaveEntity;
import com.ngudan.service.LeaderboardService;
import com.ngudan.service.SaveValidationService;
import com.ngudan.service.SessionService;
import io.quarkus.elytron.security.common.BcryptUtil;
import jakarta.inject.Inject;
import jakarta.transaction.Transactional;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.HeaderParam;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

@Path("/api/auth")
@Consumes(MediaType.APPLICATION_JSON)
@Produces(MediaType.APPLICATION_JSON)
public class AuthResource {

    private static final Pattern USERNAME_PATTERN = Pattern.compile("^[a-z0-9_]{3,24}$");
    private static final Pattern BOAT_CODE_PATTERN = Pattern.compile("^[A-Z0-9-]{4,16}$");
    private static final SecureRandom RANDOM = new SecureRandom();

    @Inject
    SessionService sessionService;

    @Inject
    SaveValidationService saveValidationService;

    @Inject
    LeaderboardService leaderboardService;

    @POST
    @Path("/register")
    @Transactional
    public Response register(RegisterRequest request) {
        if (request == null || request.username() == null || request.password() == null) {
            return Response.status(Response.Status.BAD_REQUEST)
                    .entity(new ErrorResponse("Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu."))
                    .build();
        }

        String normalizedUsername = request.username().trim().toLowerCase(Locale.ROOT);
        if (!USERNAME_PATTERN.matcher(normalizedUsername).matches()) {
            return Response.status(Response.Status.BAD_REQUEST)
                    .entity(new ErrorResponse("Tên đăng nhập phải dài 3–24 ký tự (chỉ gồm chữ cái không dấu, số và dấu _)."))
                    .build();
        }

        String password = request.password();
        if (password.length() < 6 || password.length() > 64) {
            return Response.status(Response.Status.BAD_REQUEST)
                    .entity(new ErrorResponse("Mật khẩu phải có từ 6 đến 64 ký tự."))
                    .build();
        }

        if (PlayerEntity.findByUsername(normalizedUsername) != null) {
            return Response.status(Response.Status.CONFLICT)
                    .entity(new ErrorResponse("Tên đăng nhập '" + normalizedUsername + "' đã có thuyền trưởng khác sử dụng."))
                    .build();
        }

        String displayName = (request.displayName() != null && !request.displayName().trim().isEmpty())
                ? request.displayName().trim()
                : normalizedUsername;
        if (displayName.length() > 36) {
            displayName = displayName.substring(0, 36);
        }

        String boatCode;
        if (request.boatCode() != null && !request.boatCode().trim().isEmpty()) {
            boatCode = request.boatCode().trim().toUpperCase(Locale.ROOT).replaceAll("\\s+", "-");
            if (!BOAT_CODE_PATTERN.matcher(boatCode).matches()) {
                return Response.status(Response.Status.BAD_REQUEST)
                        .entity(new ErrorResponse("Số hiệu tàu chỉ gồm chữ in hoa, số và dấu gạch ngang (4–16 ký tự, VD: NA-90268-TS)."))
                        .build();
            }
        } else {
            boatCode = generateVietnameseBoatCode();
        }

        Instant now = Instant.now();
        PlayerEntity player = new PlayerEntity();
        player.username = normalizedUsername;
        player.displayName = displayName;
        player.passwordHash = BcryptUtil.bcryptHash(password);
        player.boatCode = boatCode;
        player.createdAt = now;
        player.lastLoginAt = now;
        player.persist();

        // Always seed a fresh Level-1 starter save (3,000,000 VND) server-side & register on leaderboard
        JsonNode defaultSave = saveValidationService.createAndPersistDefaultSave(player, now);
        leaderboardService.updatePlayerScore(player.id, SaveValidationService.INITIAL_MONEY_VND, 0.0);

        String token = sessionService.createSession(player.id);
        return Response.status(Response.Status.CREATED)
                .entity(new AuthResponse(token, PlayerProfileDto.from(player), defaultSave))
                .build();
    }

    @POST
    @Path("/login")
    @Transactional
    public Response login(LoginRequest request) {
        if (request == null || request.username() == null || request.password() == null) {
            return Response.status(Response.Status.BAD_REQUEST)
                    .entity(new ErrorResponse("Vui lòng nhập tên đăng nhập và mật khẩu."))
                    .build();
        }

        String normalizedUsername = request.username().trim().toLowerCase(Locale.ROOT);
        PlayerEntity player = PlayerEntity.findByUsername(normalizedUsername);
        if (player == null || !BcryptUtil.matches(request.password(), player.passwordHash)) {
            return Response.status(Response.Status.UNAUTHORIZED)
                    .entity(new ErrorResponse("Tên đăng nhập hoặc mật khẩu không chính xác."))
                    .build();
        }

        Instant now = Instant.now();
        player.lastLoginAt = now;
        String token = sessionService.createSession(player.id);

        PlayerSaveEntity saveEntity = PlayerSaveEntity.findByPlayerId(player.id);
        JsonNode saveNode = saveEntity != null
                ? saveValidationService.parseStoredJson(saveEntity.saveJson)
                : null;
        if (saveNode == null) {
            if (saveEntity != null) {
                JsonNode fresh = saveValidationService.createDefaultSaveNode(now);
                saveEntity.saveJson = fresh.toString();
                saveEntity.money = SaveValidationService.INITIAL_MONEY_VND;
                saveEntity.totalFishCaughtKg = 0.0;
                saveEntity.updatedAt = now;
                saveNode = fresh;
            } else {
                saveNode = saveValidationService.createAndPersistDefaultSave(player, now);
            }
        }

        return Response.ok(new AuthResponse(token, PlayerProfileDto.from(player), saveNode)).build();
    }

    @POST
    @Path("/logout")
    public Response logout(@HeaderParam("Authorization") String authorizationHeader) {
        sessionService.deleteSessionFromHeader(authorizationHeader);
        return Response.ok(Map.of("ok", true)).build();
    }

    private String generateVietnameseBoatCode() {
        int digits = 90000 + RANDOM.nextInt(9999);
        return "NA-" + digits + "-TS";
    }
}
