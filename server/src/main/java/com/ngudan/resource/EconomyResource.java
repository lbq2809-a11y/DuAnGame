package com.ngudan.resource;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.ngudan.dto.ErrorResponse;
import com.ngudan.service.EconomyService;
import com.ngudan.service.SessionService;
import jakarta.inject.Inject;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.HeaderParam;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import java.util.Optional;

@Path("/api/economy")
@Consumes(MediaType.APPLICATION_JSON)
@Produces(MediaType.APPLICATION_JSON)
public class EconomyResource {

    @Inject
    SessionService sessionService;

    @Inject
    EconomyService economyService;

    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class SellRequest {
        public String speciesId;
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class RefillRequest {
        public String type;
        public Double amount;
        public Boolean fillAll;
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class UpgradeRequest {
        public String upgradeKey;
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class RescueRequest {
        public String mode;
        public Boolean wasHullFailure;
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class ClaimOrderRequest {
        public String orderId;
    }

    @POST
    @Path("/sell")
    public Response sell(
            @HeaderParam("Authorization") String authorizationHeader,
            SellRequest req
    ) {
        Optional<Long> playerIdOpt = sessionService.resolvePlayerIdFromHeader(authorizationHeader);
        if (playerIdOpt.isEmpty()) {
            return unauthorized();
        }
        EconomyService.EconomyActionResult res = economyService.sellFish(
                playerIdOpt.get(),
                req != null ? req.speciesId : null
        );
        if (!res.ok()) {
            return Response.status(Response.Status.BAD_REQUEST).entity(new ErrorResponse(res.message())).build();
        }
        return Response.ok(res).build();
    }

    @POST
    @Path("/refill")
    public Response refill(
            @HeaderParam("Authorization") String authorizationHeader,
            RefillRequest req
    ) {
        Optional<Long> playerIdOpt = sessionService.resolvePlayerIdFromHeader(authorizationHeader);
        if (playerIdOpt.isEmpty()) {
            return unauthorized();
        }
        if (req == null || req.type == null) {
            return Response.status(Response.Status.BAD_REQUEST)
                    .entity(new ErrorResponse("Thiếu loại tiếp tế."))
                    .build();
        }
        EconomyService.EconomyActionResult res = economyService.refillSupply(
                playerIdOpt.get(),
                req.type,
                req.amount,
                Boolean.TRUE.equals(req.fillAll)
        );
        if (!res.ok()) {
            return Response.status(Response.Status.BAD_REQUEST).entity(new ErrorResponse(res.message())).build();
        }
        return Response.ok(res).build();
    }

    @POST
    @Path("/upgrade")
    public Response upgrade(
            @HeaderParam("Authorization") String authorizationHeader,
            UpgradeRequest req
    ) {
        Optional<Long> playerIdOpt = sessionService.resolvePlayerIdFromHeader(authorizationHeader);
        if (playerIdOpt.isEmpty()) {
            return unauthorized();
        }
        if (req == null || req.upgradeKey == null) {
            return Response.status(Response.Status.BAD_REQUEST)
                    .entity(new ErrorResponse("Thiếu hạng mục nâng cấp."))
                    .build();
        }
        EconomyService.EconomyActionResult res = economyService.purchaseUpgrade(playerIdOpt.get(), req.upgradeKey);
        if (!res.ok()) {
            return Response.status(Response.Status.BAD_REQUEST).entity(new ErrorResponse(res.message())).build();
        }
        return Response.ok(res).build();
    }

    @POST
    @Path("/rescue")
    public Response rescue(
            @HeaderParam("Authorization") String authorizationHeader,
            RescueRequest req
    ) {
        Optional<Long> playerIdOpt = sessionService.resolvePlayerIdFromHeader(authorizationHeader);
        if (playerIdOpt.isEmpty()) {
            return unauthorized();
        }
        if (req == null || req.mode == null) {
            return Response.status(Response.Status.BAD_REQUEST)
                    .entity(new ErrorResponse("Thiếu chế độ cứu hộ."))
                    .build();
        }
        EconomyService.EconomyActionResult res = economyService.settleRescue(
                playerIdOpt.get(),
                req.mode,
                Boolean.TRUE.equals(req.wasHullFailure)
        );
        if (!res.ok()) {
            return Response.status(Response.Status.BAD_REQUEST).entity(new ErrorResponse(res.message())).build();
        }
        return Response.ok(res).build();
    }

    @POST
    @Path("/claim-order")
    public Response claimDailyOrder(
            @HeaderParam("Authorization") String authorizationHeader,
            ClaimOrderRequest req
    ) {
        Optional<Long> playerIdOpt = sessionService.resolvePlayerIdFromHeader(authorizationHeader);
        if (playerIdOpt.isEmpty()) {
            return unauthorized();
        }
        if (req == null || req.orderId == null || req.orderId.isBlank()) {
            return Response.status(Response.Status.BAD_REQUEST)
                    .entity(new ErrorResponse("Thiếu mã đơn hàng hằng ngày."))
                    .build();
        }
        EconomyService.EconomyActionResult res = economyService.claimDailyOrder(
                playerIdOpt.get(),
                req.orderId
        );
        if (!res.ok()) {
            return Response.status(Response.Status.BAD_REQUEST).entity(new ErrorResponse(res.message())).build();
        }
        return Response.ok(res).build();
    }

    private Response unauthorized() {
        return Response.status(Response.Status.UNAUTHORIZED)
                .entity(new ErrorResponse("Phiên đăng nhập đã hết hạn hoặc không hợp lệ."))
                .build();
    }
}
