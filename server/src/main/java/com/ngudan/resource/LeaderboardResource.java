package com.ngudan.resource;

import com.ngudan.service.LeaderboardService;
import com.ngudan.service.SessionService;
import jakarta.inject.Inject;
import jakarta.ws.rs.DefaultValue;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.HeaderParam;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;

@Path("/api/leaderboard")
@Produces(MediaType.APPLICATION_JSON)
public class LeaderboardResource {

    @Inject
    LeaderboardService leaderboardService;

    @Inject
    SessionService sessionService;

    @GET
    public Response getLeaderboard(
            @QueryParam("by") @DefaultValue("money") String by,
            @QueryParam("limit") @DefaultValue("10") int limit,
            @HeaderParam("Authorization") String authorizationHeader
    ) {
        Long callerId = sessionService.resolvePlayerIdFromHeader(authorizationHeader).orElse(null);
        LeaderboardService.LeaderboardResponse body = leaderboardService.getLeaderboard(by, limit, callerId);
        return Response.ok(body).build();
    }
}
