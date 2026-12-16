package com.ngudan.resource;

import com.ngudan.dto.HealthResponse;
import com.ngudan.service.SessionService;
import jakarta.inject.Inject;
import jakarta.persistence.EntityManager;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import java.time.Instant;

@Path("/api/health")
@Produces(MediaType.APPLICATION_JSON)
public class HealthResource {

    @Inject
    EntityManager entityManager;

    @Inject
    SessionService sessionService;

    @GET
    public Response health() {
        boolean postgresUp = checkPostgres();
        boolean redisUp = sessionService.ping();

        boolean allUp = postgresUp && redisUp;
        HealthResponse body = new HealthResponse(
                allUp ? "OK" : "DEGRADED",
                postgresUp ? "UP" : "DOWN",
                redisUp ? "UP" : "DOWN",
                Instant.now()
        );
        return Response.status(allUp ? Response.Status.OK : Response.Status.SERVICE_UNAVAILABLE)
                .entity(body)
                .build();
    }

    private boolean checkPostgres() {
        try {
            Object res = entityManager.createNativeQuery("SELECT 1").getSingleResult();
            return res != null;
        } catch (Exception e) {
            return false;
        }
    }
}
