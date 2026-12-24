# ==============================================================================
# Ngu Dan Lach Quen 3D — Quarkus Backend Multi-Stage Dockerfile (Cloud Free-Tier Ready)
# ==============================================================================

# Stage 1: Build Quarkus fast-jar with Maven & Java 21
FROM maven:3.9-eclipse-temurin-21-alpine AS builder
WORKDIR /build

COPY pom.xml settings.xml ./
RUN mvn -B -q -s settings.xml dependency:go-offline io.quarkus.platform:quarkus-maven-plugin:go-offline

COPY src ./src
RUN mvn -B -s settings.xml package -DskipTests

# Stage 2: Minimal Java 21 JRE runtime tuned for free-tier cloud containers (512MB RAM)
FROM eclipse-temurin:21-jre-alpine
WORKDIR /app

ENV PORT=8080
ENV JAVA_OPTS="-Xms128m -Xmx320m -XX:+UseSerialGC -Dquarkus.http.host=0.0.0.0"

COPY --from=builder /build/target/quarkus-app/lib/ ./lib/
COPY --from=builder /build/target/quarkus-app/*.jar ./
COPY --from=builder /build/target/quarkus-app/app/ ./app/
COPY --from=builder /build/target/quarkus-app/quarkus/ ./quarkus/

EXPOSE 8080

ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -Dquarkus.http.port=${PORT:-8080} -jar quarkus-run.jar"]
