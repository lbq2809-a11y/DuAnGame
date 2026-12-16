package com.ngudan.resource;

import com.fasterxml.jackson.databind.JsonNode;
import com.ngudan.dto.ErrorResponse;
import com.ngudan.dto.PlayerProfileDto;
import com.ngudan.dto.SavePayloadResponse;
import com.ngudan.entity.PlayerEntity;
import com.ngudan.entity.PlayerSaveEntity;
import com.ngudan.service.EconomyService;
import com.ngudan.service.SaveValidationService;
import com.ngudan.service.SessionService;
import jakarta.inject.Inject;
import jakarta.transaction.Transactional;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.HeaderParam;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;

@Path("/api/player/save")
@Produces(MediaType.APPLICATION_JSON)
public class PlayerSaveResource {

    @Inject
    SessionService sessionService;

    @Inject
    SaveValidationService saveValidationService;

    @Inject
    EconomyService economyService;

    @GET
    @Transactional
    public Response getSave(@HeaderParam("Authorization") String authorizationHeader) {
        Optional<Long> playerIdOpt = sessionService.resolvePlayerIdFromHeader(authorizationHeader);
        if (playerIdOpt.isEmpty()) {
            return Response.status(Response.Status.UNAUTHORIZED)
                    .entity(new ErrorResponse("Phiên đăng nhập đã hết hạn hoặc không hợp lệ."))
                    .build();
        }

        PlayerEntity player = PlayerEntity.findById(playerIdOpt.get());
        if (player == null) {
            return Response.status(Response.Status.UNAUTHORIZED)
                    .entity(new ErrorResponse("Không tìm thấy tài khoản thuyền trưởng."))
                    .build();
        }

        PlayerSaveEntity saveEntity = PlayerSaveEntity.findByPlayerId(player.id);
        JsonNode saveNode = saveEntity != null
                ? saveValidationService.parseStoredJson(saveEntity.saveJson)
                : null;
        Instant updatedAt;
        if (saveNode == null) {
            Instant now = Instant.now();
            if (saveEntity != null) {
                JsonNode fresh = saveValidationService.createDefaultSaveNode(now);
                saveEntity.saveJson = fresh.toString();
                saveEntity.money = SaveValidationService.INITIAL_MONEY_VND;
                saveEntity.totalFishCaughtKg = 0.0;
                saveEntity.updatedAt = now;
                saveNode = fresh;
                updatedAt = now;
            } else {
                saveNode = saveValidationService.createAndPersistDefaultSave(player, now);
                updatedAt = now;
            }
        } else {
            updatedAt = saveEntity.updatedAt;
        }

        return Response.ok(new SavePayloadResponse(PlayerProfileDto.from(player), saveNode, updatedAt)).build();
    }

    @PUT
    @Consumes(MediaType.APPLICATION_JSON)
    @Transactional
    public Response putSave(
            @HeaderParam("Authorization") String authorizationHeader,
            JsonNode body
    ) {
        Optional<Long> playerIdOpt = sessionService.resolvePlayerIdFromHeader(authorizationHeader);
        if (playerIdOpt.isEmpty()) {
            return Response.status(Response.Status.UNAUTHORIZED)
                    .entity(new ErrorResponse("Phiên đăng nhập đã hết hạn hoặc không hợp lệ."))
                    .build();
        }

        PlayerEntity player = PlayerEntity.findById(playerIdOpt.get());
        if (player == null) {
            return Response.status(Response.Status.UNAUTHORIZED)
                    .entity(new ErrorResponse("Không tìm thấy tài khoản thuyền trưởng."))
                    .build();
        }

        try {
            JsonNode safeSave = economyService.mergeAndPersistSafeState(player, body);
            return Response.ok(Map.of(
                    "ok", true,
                    "updatedAt", safeSave.path("savedAt").asText(Instant.now().toString()),
                    "save", safeSave
            )).build();
        } catch (IllegalArgumentException e) {
            return Response.status(Response.Status.BAD_REQUEST)
                    .entity(new ErrorResponse(e.getMessage()))
                    .build();
        }
    }

    @POST
    @Path("/reset")
    @Transactional
    public Response resetSave(@HeaderParam("Authorization") String authorizationHeader) {
        Optional<Long> playerIdOpt = sessionService.resolvePlayerIdFromHeader(authorizationHeader);
        if (playerIdOpt.isEmpty()) {
            return Response.status(Response.Status.UNAUTHORIZED)
                    .entity(new ErrorResponse("Phiên đăng nhập đã hết hạn hoặc không hợp lệ."))
                    .build();
        }

        PlayerEntity player = PlayerEntity.findById(playerIdOpt.get());
        if (player == null) {
            return Response.status(Response.Status.UNAUTHORIZED)
                    .entity(new ErrorResponse("Không tìm thấy tài khoản thuyền trưởng."))
                    .build();
        }

        JsonNode freshSave = economyService.resetPlayerSave(player);
        return Response.ok(Map.of("ok", true, "save", freshSave)).build();
    }
}
