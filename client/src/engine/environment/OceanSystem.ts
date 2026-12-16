import * as THREE from 'three';
import {
  GERSTNER_WAVES,
  GRAVITY,
  HARBOR_CALM_CENTER_X,
  HARBOR_CALM_CENTER_Z,
  HARBOR_CALM_INNER_R,
  HARBOR_CALM_MIN_FACTOR,
  HARBOR_CALM_OUTER_R,
  MAX_Q_PER_WAVE,
  STEEPNESS_GAIN,
  TWO_PI,
} from '../utils/WaveMath';
import { SKY_PMREM_CUBE_SIZE, type SkyLightingState } from './SkySystem';

/** Performance Budget: 2000m x 2000m, 256 x 256 segments (~66,049 verts, exact cellSize = 7.8125m) */
export const OCEAN_SIZE = 2000;
export const OCEAN_SEGMENTS = 256;
export const OCEAN_CELL_SIZE = OCEAN_SIZE / OCEAN_SEGMENTS;

// Exact Three.js PMREMGenerator CubeUV atlas layout for SKY_PMREM_CUBE_SIZE
const PMREM_MAX_MIP = Math.log2(SKY_PMREM_CUBE_SIZE); // 7.0 for size 128
const PMREM_ATLAS_WIDTH = 3 * Math.max(SKY_PMREM_CUBE_SIZE, 16 * 7); // 384
const PMREM_ATLAS_HEIGHT = 4 * SKY_PMREM_CUBE_SIZE; // 512

const OCEAN_VERTEX_SHADER = /* glsl */ `
  precision highp float;

  const float GRAVITY = ${GRAVITY.toFixed(5)};
  const float TWO_PI = ${TWO_PI.toFixed(7)};
  const float MAX_Q_PER_WAVE = ${MAX_Q_PER_WAVE.toFixed(4)};
  const float STEEPNESS_GAIN = ${STEEPNESS_GAIN.toFixed(4)};
  const int WAVE_COUNT = 4;

  // x = dirX, y = dirZ, z = wavelength, w = steepness
  uniform vec4 uWaveParamsA[WAVE_COUNT];
  // x = amplitude, y = speedScale, z = unused, w = unused
  uniform vec4 uWaveParamsB[WAVE_COUNT];

  uniform float uTime;
  uniform float uWaveIntensity;
  uniform vec2 uCameraXZ;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaveHeight;
  varying float vCrestFactor;
  varying float vCameraDist;
  varying float vHorizDist;

  void main() {
    // Compute world-space coordinates BEFORE wave displacement so grid snapping never causes vertex swimming
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    float gx = worldPos.x;
    float gz = worldPos.z;

    float horizDist = length(vec2(gx, gz) - uCameraXZ);
    // Keep 100% exact displacement within 740m (matches CPU WaveMath), fade smoothly to 0 at horizon edge (960m)
    float distAtten = 1.0 - smoothstep(740.0, 960.0, horizDist);
    // Sheltered harbor calm zone matching WaveMath.getHarborCalmFactor(x, z)
    float harborDist = length(vec2(gx - (${HARBOR_CALM_CENTER_X.toFixed(2)}), gz - (${HARBOR_CALM_CENTER_Z.toFixed(2)})));
    float harborCalm = mix(${HARBOR_CALM_MIN_FACTOR.toFixed(3)}, 1.0, smoothstep(${HARBOR_CALM_INNER_R.toFixed(1)}, ${HARBOR_CALM_OUTER_R.toFixed(1)}, harborDist));
    float intensity = max(0.0, uWaveIntensity) * distAtten * harborCalm;

    vec3 disp = vec3(0.0);
    vec3 tangent = vec3(1.0, 0.0, 0.0);
    vec3 binormal = vec3(0.0, 0.0, 1.0);
    float jacobianCompression = 0.0;

    for (int i = 0; i < WAVE_COUNT; i++) {
      vec2 dir = uWaveParamsA[i].xy;
      float wavelength = uWaveParamsA[i].z;
      float steepness = uWaveParamsA[i].w;
      float baseAmp = uWaveParamsB[i].x;
      float speedScale = uWaveParamsB[i].y;

      float k = TWO_PI / wavelength;
      float omega = sqrt(GRAVITY * k) * speedScale;
      float amp = baseAmp * intensity;

      float q = min(steepness * k * amp * STEEPNESS_GAIN, MAX_Q_PER_WAVE);
      float horizontalAmp = q / k;

      float phase = k * (dir.x * gx + dir.y * gz) - omega * uTime;
      float cosP = cos(phase);
      float sinP = sin(phase);

      disp.x += dir.x * horizontalAmp * cosP;
      disp.y += amp * sinP;
      disp.z += dir.y * horizontalAmp * cosP;

      float ka = k * amp;
      float dxx = dir.x * dir.x;
      float dzz = dir.y * dir.y;
      float dxz = dir.x * dir.y;

      tangent.x -= dxx * q * sinP;
      tangent.y += dir.x * ka * cosP;
      tangent.z -= dxz * q * sinP;

      binormal.x -= dxz * q * sinP;
      binormal.y += dir.y * ka * cosP;
      binormal.z -= dzz * q * sinP;

      jacobianCompression += q * sinP;
    }

    vec3 displacedWorld = worldPos.xyz + disp;
    vec3 surfNormal = normalize(cross(binormal, tangent));

    vWorldPos = displacedWorld;
    vNormal = surfNormal;
    vWaveHeight = disp.y;
    vCrestFactor = clamp((jacobianCompression - 0.18) / 0.55, 0.0, 1.0);
    vCameraDist = length(cameraPosition - displacedWorld);
    vHorizDist = horizDist;

    gl_Position = projectionMatrix * viewMatrix * vec4(displacedWorld, 1.0);
  }
`;

const OCEAN_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  #define ENVMAP_TYPE_CUBE_UV
  #define CUBEUV_MAX_MIP ${PMREM_MAX_MIP.toFixed(1)}
  #define CUBEUV_TEXEL_WIDTH ${(1.0 / PMREM_ATLAS_WIDTH).toFixed(10)}
  #define CUBEUV_TEXEL_HEIGHT ${(1.0 / PMREM_ATLAS_HEIGHT).toFixed(10)}
  #include <cube_uv_reflection_fragment>

  uniform float uTime;
  uniform float uWaveIntensity;

  // Seamless tileable procedural detail normal map (sampled twice in skewed scrolling directions)
  uniform sampler2D uDetailNormalMap;

  // Cached Sky PMREM CubeUV environment texture
  uniform sampler2D uEnvMap;
  uniform float uHasEnvMap;

  // Stage-3 coastal water depth model (distance to Lach Quen headland, quay wall & breakwater)
  uniform float uWaterDepth;
  uniform float uCoastEnabled;

  // Step 2B.5: Inverse world matrix of boat hull to prevent ocean surface from clipping inside deck
  uniform mat4 uBoatInvMatrix;
  uniform float uBoatMaskEnabled;

  // Step 3A: High-pressure night fishing lights illuminating ocean water & ripples
  uniform vec3 uBoatLightPos;
  uniform float uBoatLightIntensity;
  uniform float uBoatLightRadius;

  // Primary celestial light (Sun during day, Moon at night)
  uniform vec3 uLightDir;
  uniform vec3 uLightColor;
  uniform float uLightIntensity;

  // Sky / atmosphere colors synchronized with SkySystem
  uniform vec3 uSkyZenithColor;
  uniform vec3 uSkyHorizonColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uDayFactor;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaveHeight;
  varying float vCrestFactor;
  varying float vCameraDist;
  varying float vHorizDist;

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float noise2D(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);

    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));

    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  // Optimized 3-octave FBM (nearly 2x faster on iGPU while keeping organic patchy foam)
  float fbm(vec2 p) {
    float value = 0.0;
    float amp = 0.54;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 3; i++) {
      value += amp * noise2D(p);
      p = rot * p * 2.04 + vec2(19.7, 37.3);
      amp *= 0.48;
    }
    return value;
  }

  // Samples 2 skewed scrolling detail normal layers and blends them into the Gerstner normal
  vec3 perturbNormalWithDetailMaps(vec3 macroN, vec2 worldXZ, float time, float distFade, float intensity) {
    // Layer 1: broader wind ripples drifting NE
    vec2 uv1 = worldXZ * 0.042 + vec2(0.031, 0.018) * time;
    // Layer 2: finer rotated cross-ripples (~37 deg skew) drifting at a different speed
    mat2 skewRot = mat2(0.7986, -0.6018, 0.6018, 0.7986);
    vec2 uv2 = (skewRot * worldXZ) * 0.118 + vec2(-0.026, 0.044) * time;

    vec3 n1 = texture2D(uDetailNormalMap, uv1).xyz * 2.0 - 1.0;
    vec3 n2 = texture2D(uDetailNormalMap, uv2).xyz * 2.0 - 1.0;

    // Whiteout / Reoriented detail normal blend in tangent space (XY = slope, Z = up)
    vec2 combinedSlope = n1.xy * 0.62 + n2.xy * 0.48;
    float detailStrength = (0.34 + 0.18 * clamp(intensity, 0.2, 2.0)) * distFade;
    combinedSlope *= detailStrength;

    // Construct orthonormal TBN frame from macro Gerstner normal
    vec3 upRef = vec3(0.0, 0.0, 1.0);
    vec3 T = normalize(cross(upRef, macroN));
    vec3 B = normalize(cross(macroN, T));

    return normalize(macroN + T * combinedSlope.x + B * combinedSlope.y);
  }

  // Exact interior hull mask matching BoatModel.ts profile (minus 0.14m plank thickness)
  bool isInsideBoatHull(vec3 localP) {
    if (
      localP.z < -7.82 || localP.z > 7.86 ||
      abs(localP.x) > 2.22 ||
      localP.y < -1.55 || localP.y > 2.42
    ) {
      return false;
    }

    float t = clamp((localP.z + 8.0) / 16.0, 0.0, 1.0);

    float halfBeam;
    if (t < 0.48) {
      float u = t / 0.48;
      halfBeam = 0.03 + 2.07 * pow(max(1e-5, sin(u * 1.5707963)), 0.78);
    } else {
      float u = (t - 0.48) / 0.52;
      halfBeam = 2.1 - 0.46 * pow(max(1e-5, u), 1.85);
    }

    float keelY = -1.45;
    if (t < 0.18) {
      float u = 1.0 - t / 0.18;
      keelY = -1.45 + 1.18 * pow(max(1e-5, u), 2.1);
    } else if (t > 0.72) {
      float u = (t - 0.72) / 0.28;
      keelY = -1.45 + 0.4 * u * u;
    }

    float bowSweep = pow(max(1e-5, 1.0 - t / 0.58), 2.25) * 0.96;
    float sternRise = pow(max(1e-5, (t - 0.58) / 0.42), 1.9) * 0.28;
    float gunwaleY = 1.41 + bowSweep + sternRise;

    if (localP.y < keelY || localP.y > (gunwaleY - 0.03)) {
      return false;
    }

    float yNorm = clamp((localP.y - keelY) / max(gunwaleY - keelY, 0.01), 0.0, 1.0);
    float s = pow(max(1e-5, yNorm), 1.0869565);
    float bowFactor = max(0.0, 1.0 - t * 2.3);

    float widthFactor;
    if (s < 0.32) {
      float u = s / 0.32;
      widthFactor = 0.02 + 0.68 * pow(max(1e-5, u), 0.72);
    } else if (s < 0.66) {
      float u = (s - 0.32) / 0.34;
      widthFactor = 0.7 + 0.28 * sin(u * 1.5707963);
    } else {
      float u = (s - 0.66) / 0.34;
      float flare = 0.025 + 0.08 * bowFactor;
      widthFactor = 0.98 + flare * u;
    }

    // Inset by 0.14m wooden hull thickness so outside water meets hull skin seamlessly with zero gap
    float innerHalfWidth = max(0.0, halfBeam * widthFactor - 0.14);
    return abs(localP.x) < innerHalfWidth;
  }

  // Signed distance to axis-aligned 2D box (for quay wall & breakwater shoreline foam/depth)
  float sdBox2D(vec2 p, vec2 b) {
    vec2 q = abs(p) - b;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  }

  // Computes approximate coastal seabed depth (meters) around Lach Quen headland & jetties
  float computeCoastalWaterDepth(vec2 xz) {
    if (uCoastEnabled < 0.5) return uWaterDepth;
    // Fast far-from-coast early-out (saves ALU out at open sea)
    if (xz.y < 32.0 || xz.y > 330.0 || xz.x < -140.0 || xz.x > 165.0) {
      return uWaterDepth;
    }

    // Distance to main headland core (12, 205, r=64) & east shoulder (58, 185, r=34)
    float dIsland1 = length(xz - vec2(12.0, 205.0)) - 64.0;
    float dIsland2 = length(xz - vec2(58.0, 185.0)) - 34.0;
    float dQuay = sdBox2D(xz - vec2(8.0, 156.0), vec2(54.0, 14.0));
    float dBreakwater = sdBox2D(xz - vec2(-44.5, 124.0), vec2(5.5, 28.0));

    float shoreDist = min(min(dIsland1, dIsland2), min(dQuay, dBreakwater));
    // Deepens smoothly from 0m at shoreline to ~28m out in open channel
    return clamp(shoreDist * 0.42 + 0.6, 0.2, uWaterDepth);
  }

  void main() {
    if (uBoatMaskEnabled > 0.5) {
      vec3 localP = (uBoatInvMatrix * vec4(vWorldPos, 1.0)).xyz;
      if (isInsideBoatHull(localP)) {
        discard;
      }
    }

    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uLightDir);

    // Smoothly attenuate detail ripples at far distances to prevent aliasing
    float detailFade = 1.0 - smoothstep(45.0, 480.0, vCameraDist);
    vec3 baseN = normalize(vNormal);
    vec3 N = perturbNormalWithDetailMaps(baseN, vWorldPos.xz, uTime, detailFade, uWaveIntensity);

    float NdotV = max(dot(N, V), 0.001);
    float NdotL = max(dot(N, L), 0.0);

    // Smoothed Schlick Fresnel with subtle distance damping to prevent harsh grazing horizon bands
    float distGrazingDamp = mix(1.0, 0.78, smoothstep(140.0, 720.0, vCameraDist));
    float fresnel = (0.02 + 0.90 * pow(1.0 - NdotV, 4.6)) * distGrazingDamp;
    fresnel = clamp(fresnel, 0.02, 0.86);

    // Deep offshore East Sea palette + Stage-3 shallow coastal turquoise transition
    vec3 deepDay = vec3(0.007, 0.042, 0.092);
    vec3 deepNight = vec3(0.003, 0.011, 0.025);
    vec3 shallowTurquoiseDay = vec3(0.032, 0.36, 0.39);
    vec3 shallowTurquoiseNight = vec3(0.009, 0.068, 0.098);

    float localWaterDepth = computeCoastalWaterDepth(vWorldPos.xz);
    float shallowFactor = 1.0 - smoothstep(1.0, 17.0, localWaterDepth);
    vec3 deepColor = mix(deepNight, deepDay, uDayFactor);
    vec3 sssColor = mix(shallowTurquoiseNight, shallowTurquoiseDay, uDayFactor);
    vec3 baseWaterColor = mix(deepColor, sssColor * 0.85, shallowFactor);

    // Water body diffuse + ambient bounce
    float ambientWater = mix(0.24, 0.52, uDayFactor);
    vec3 waterBody = baseWaterColor * (ambientWater + NdotL * 0.85 * uLightIntensity);

    // Subsurface Scattering (SSS) through elevated/backlit wave crests
    float heightNorm = clamp((vWaveHeight + 0.35 * uWaveIntensity) / max(1.4 * uWaveIntensity, 0.35), 0.0, 1.0);
    float viewBacklight = pow(clamp(dot(V, -L + N * 0.45), 0.0, 1.0), 3.0);
    float crestThinness = clamp(heightNorm * 0.72 + vCrestFactor * 0.58, 0.0, 1.0);
    float sssIntensity = crestThinness * (0.26 + 1.15 * viewBacklight) * (0.22 + 0.85 * uLightIntensity);
    waterBody += sssColor * sssIntensity;

    // Sky reflection from cached PMREM CubeMap with soft HDR rolloff & horizon misting
    vec3 R = reflect(-V, N);
    vec3 sampleR = normalize(vec3(R.x, max(R.y, 0.045), R.z));
    float farBlur = smoothstep(80.0, 680.0, vCameraDist);
    float reflRoughness = mix(0.06, 0.46, farBlur);

    vec3 skyRefl;
    if (uHasEnvMap > 0.5) {
      vec3 rawEnv = textureCubeUV(uEnvMap, sampleR, reflRoughness).rgb;
      // Softly compress extreme sunset/sun-disc HDR peaks near the horizon so reflections stay natural
      skyRefl = rawEnv / (vec3(1.0) + rawEnv * 0.28);
      float horizonSoft = smoothstep(0.0, 0.16, R.y);
      vec3 calmHorizon = mix(uFogColor * 0.85, uSkyZenithColor * 0.8, 0.25);
      skyRefl = mix(calmHorizon, skyRefl, 0.30 + 0.70 * horizonSoft);
    } else {
      float reflElev = clamp(sampleR.y, 0.0, 1.0);
      skyRefl = mix(uSkyHorizonColor, uSkyZenithColor, pow(reflElev, 0.52));
    }

    vec3 surfaceColor = mix(waterBody, skyRefl, fresnel);

    // Dual-lobe crisp sunlight / moonlight glitter path
    vec3 H = normalize(L + V);
    float NdotH = max(dot(N, H), 0.0);
    float specTight = pow(NdotH, 460.0) * 4.0;
    float specMid = pow(NdotH, 72.0) * 0.36;
    float horizonLightFade = smoothstep(-0.02, 0.08, L.y);
    surfaceColor += uLightColor * (specTight + specMid) * uLightIntensity * horizonLightFade;

    // Step 3A/3B: High-pressure fishing lamp deep translucent underwater glow & crisp wave-crest specular
    float boatLampFoamBoost = 0.0;
    if (uBoatLightIntensity > 0.001) {
      vec3 toLight = uBoatLightPos - vWorldPos;
      float horizLightDist = length(toLight.xz);
      float radius = max(uBoatLightRadius, 1.0);

      if (horizLightDist < radius) {
        float radialNorm = 1.0 - smoothstep(1.2, radius, horizLightDist);
        float nightBoost = mix(0.22, 1.0, 1.0 - uDayFactor);
        float lampPower = uBoatLightIntensity * nightBoost;

        // 1. Deeper, more translucent turquoise-emerald underwater glow (~60% diffuse to preserve trough depth)
        float radialSafe = max(radialNorm, 0.0001);
        float glowFalloff = pow(radialSafe, 2.05);
        float waveContrast = 0.52 + 0.58 * clamp(vWaveHeight * 0.48 + 0.48, 0.0, 1.0) + 0.25 * vCrestFactor;
        float rippleDepth = 0.68 + 0.48 * clamp((1.0 - N.y) * 5.2, 0.0, 1.0);
        vec3 nearGlowColor = vec3(0.22, 0.72, 0.62); // Clear translucent turquoise-gold near hull
        vec3 farGlowColor = vec3(0.02, 0.34, 0.42);  // Deep marine emerald-cyan fading outward
        vec3 underwaterColor = mix(farGlowColor, nearGlowColor, pow(radialSafe, 1.8));
        surfaceColor += underwaterColor * glowFalloff * waveContrast * rippleDepth * lampPower * 0.58;

        // 2. Crisp sparkling specular glints on wave crests & ripples from overhead metal-halide lamps
        vec3 Lboat = normalize(toLight);
        vec3 Hboat = normalize(Lboat + V);
        float NdotHboat = max(dot(N, Hboat), 0.0);
        float specFalloff = pow(max(1.0 - smoothstep(1.2, radius * 0.9, horizLightDist), 0.0001), 1.35);
        float lampSpecTight = pow(NdotHboat, 260.0) * 3.6;
        float lampSpecBroad = pow(NdotHboat, 42.0) * 0.34;
        vec3 lampSpecColor = vec3(1.0, 0.94, 0.76);
        surfaceColor += lampSpecColor * (lampSpecTight + lampSpecBroad) * specFalloff * lampPower;

        boatLampFoamBoost = glowFalloff * lampPower * 0.55;
      }
    }

    // Lightweight organic sea foam (fast single-noise warp + 3-octave FBM)
    vec2 foamCoord = vWorldPos.xz * 0.19 + vec2(uTime * 0.11, -uTime * 0.07);
    vec2 warp = vec2(
      noise2D(foamCoord * 0.85 + vec2(3.1, 1.7)),
      noise2D(foamCoord * 0.85 + vec2(8.3, 5.2))
    );
    float foamFbm = fbm(foamCoord + (warp - 0.5) * 1.25);
    float foamLace = noise2D(vWorldPos.xz * 0.88 - vec2(uTime * 0.19, uTime * 0.13));

    float slopeSteepness = clamp(1.0 - baseN.y, 0.0, 1.0) * 3.8;
    float crestDrive = vCrestFactor * 0.85 + slopeSteepness * 0.55 + heightNorm * 0.22;
    float intensityScale = smoothstep(0.32, 1.65, uWaveIntensity);

    // Multiply FBM breakup directly against crest drive so foam breaks into natural patches & streaks
    float rawFoam = crestDrive * (0.55 + 0.95 * foamFbm) * (0.45 + 0.75 * intensityScale);
    float patchyFoam = smoothstep(0.46, 0.88, rawFoam) * smoothstep(0.30, 0.74, foamFbm * 0.62 + foamLace * 0.58);
    // Faint frothy foam web trailing slightly below the brightest whitecaps
    float foamWeb = smoothstep(0.34, 0.68, rawFoam) * smoothstep(0.56, 0.84, foamLace) * 0.35;
    float foamMask = clamp(patchyFoam + foamWeb, 0.0, 0.9);
    foamMask *= smoothstep(0.28, 0.6, uWaveIntensity);
    foamMask *= (1.0 - smoothstep(220.0, 760.0, vCameraDist));

    // Step 4A.5: Soft organic FBM-warped shoreline surf foam (breaks up straight seawall/island edges)
    if (localWaterDepth < 6.5) {
      float shoreNoiseA = fbm(vWorldPos.xz * 0.14 + vec2(uTime * 0.08, -uTime * 0.06));
      float shoreNoiseB = noise2D(vWorldPos.xz * 0.42 - vec2(uTime * 0.15, uTime * 0.11));
      float warpedDepth = localWaterDepth + (shoreNoiseA - 0.48) * 2.6 + (shoreNoiseB - 0.5) * 1.15;

      // Soft inner clinging surf + gentle secondary lapping wave ribbon fading organically offshore
      float innerSurf = 1.0 - smoothstep(0.15, 2.35, warpedDepth);
      float outerLap = (1.0 - smoothstep(0.6, 4.8, warpedDepth)) *
        smoothstep(0.35, 0.92, 0.5 + 0.5 * sin(warpedDepth * 2.4 - uTime * 1.65 + shoreNoiseA * 3.6));

      float organicLace = smoothstep(0.24, 0.78, shoreNoiseA * 0.62 + shoreNoiseB * 0.52);
      float shoreFoam = (innerSurf * 0.62 + outerLap * 0.48) * organicLace;
      float shoreDistFade = 1.0 - smoothstep(220.0, 560.0, vCameraDist);
      foamMask = max(foamMask, clamp(shoreFoam * 0.78 * shoreDistFade, 0.0, 0.78));
    }

    vec3 foamTint = mix(uSkyHorizonColor * 0.48 + vec3(0.08, 0.11, 0.14), vec3(0.93, 0.96, 0.98), 0.68);
    vec3 foamLit = foamTint * (mix(0.32, 0.75, uDayFactor) + NdotL * 0.65 * uLightIntensity + boatLampFoamBoost);
    surfaceColor = mix(surfaceColor, foamLit, foamMask * 0.82);

    // Match Scene FogExp2 + stronger far horizon misting so sunset/day horizon melts cleanly
    float expFog = 1.0 - exp(-uFogDensity * uFogDensity * vCameraDist * vCameraDist);
    float rimFade = smoothstep(460.0, 935.0, vHorizDist);
    float fogFactor = clamp(max(expFog, rimFade * rimFade * (3.0 - 2.0 * rimFade)), 0.0, 1.0);
    vec3 finalColor = mix(surfaceColor, uFogColor, fogFactor);

    gl_FragColor = vec4(finalColor, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class OceanSystem {
  public readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  public readonly cellSize = OCEAN_CELL_SIZE;

  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly detailNormalTexture: THREE.CanvasTexture;

  constructor() {
    // Uniform 2000m x 2000m grid with 256 x 256 segments (~66k vertices, exact 7.8125m cells)
    this.geometry = new THREE.PlaneGeometry(
      OCEAN_SIZE,
      OCEAN_SIZE,
      OCEAN_SEGMENTS,
      OCEAN_SEGMENTS,
    );
    this.geometry.rotateX(-Math.PI / 2);

    this.detailNormalTexture = this.createSeamlessDetailNormalTexture(256);

    const waveParamsA = GERSTNER_WAVES.map(
      (w) => new THREE.Vector4(w.directionX, w.directionZ, w.wavelength, w.steepness),
    );
    const waveParamsB = GERSTNER_WAVES.map(
      (w) => new THREE.Vector4(w.amplitude, w.speedScale, 0, 0),
    );

    this.material = new THREE.ShaderMaterial({
      vertexShader: OCEAN_VERTEX_SHADER,
      fragmentShader: OCEAN_FRAGMENT_SHADER,
      uniforms: {
        uWaveParamsA: { value: waveParamsA },
        uWaveParamsB: { value: waveParamsB },
        uTime: { value: 0 },
        uWaveIntensity: { value: 1.0 },
        uCameraXZ: { value: new THREE.Vector2(0, 0) },
        uDetailNormalMap: { value: this.detailNormalTexture },
        uEnvMap: { value: null },
        uHasEnvMap: { value: 0.0 },
        uWaterDepth: { value: 100.0 },
        uCoastEnabled: { value: 1.0 },
        uBoatInvMatrix: { value: new THREE.Matrix4() },
        uBoatMaskEnabled: { value: 0.0 },
        uBoatLightPos: { value: new THREE.Vector3(0, 3.6, 0) },
        uBoatLightIntensity: { value: 0.0 },
        uBoatLightRadius: { value: 58.0 },
        uLightDir: { value: new THREE.Vector3(0.4, 0.7, -0.5).normalize() },
        uLightColor: { value: new THREE.Color(0xfff4e0) },
        uLightIntensity: { value: 1.8 },
        uSkyZenithColor: { value: new THREE.Color(0x1b4e8f) },
        uSkyHorizonColor: { value: new THREE.Color(0x9bc4e2) },
        uFogColor: { value: new THREE.Color(0x9bc4e2) },
        uFogDensity: { value: 0.0016 },
        uDayFactor: { value: 1.0 },
      },
      side: THREE.FrontSide,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  /**
   * Generates a 100% seamlessly tileable multi-octave ripple normal map via CanvasTexture.
   * Hardware mipmapping + anisotropic filtering keeps distant waves crisp without aliasing.
   */
  private createSeamlessDetailNormalTexture(size: number): THREE.CanvasTexture {
    const heights = new Float32Array(size * size);

    // Deterministic periodic 2D hash on torus [0, period)
    const periodicHash = (ix: number, iy: number, period: number): number => {
      const wx = ((ix % period) + period) % period;
      const wy = ((iy % period) + period) % period;
      const h = Math.sin(wx * 127.1 + wy * 311.7 + period * 19.3) * 43758.5453123;
      return h - Math.floor(h);
    };

    const periodicValueNoise = (u: number, v: number, period: number): number => {
      const fx = u * period;
      const fy = v * period;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);

      const n00 = periodicHash(x0, y0, period);
      const n10 = periodicHash(x0 + 1, y0, period);
      const n01 = periodicHash(x0, y0 + 1, period);
      const n11 = periodicHash(x0 + 1, y0 + 1, period);

      const nx0 = n00 + (n10 - n00) * sx;
      const nx1 = n01 + (n11 - n01) * sx;
      return nx0 + (nx1 - nx0) * sy;
    };

    // Synthesize 4 periodic octaves of organic ocean ripples
    const octaves = [
      { period: 6, amp: 0.45 },
      { period: 12, amp: 0.28 },
      { period: 24, amp: 0.16 },
      { period: 48, amp: 0.08 },
    ];

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        let h = 0;
        for (let o = 0; o < octaves.length; o++) {
          h += periodicValueNoise(u, v, octaves[o].period) * octaves[o].amp;
        }
        heights[y * size + x] = h;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(size, size);
      const data = img.data;
      const strength = 5.4;

      for (let y = 0; y < size; y++) {
        const ym = (y - 1 + size) % size;
        const yp = (y + 1) % size;
        for (let x = 0; x < size; x++) {
          const xm = (x - 1 + size) % size;
          const xp = (x + 1) % size;

          const dX = (heights[y * size + xp] - heights[y * size + xm]) * strength;
          const dY = (heights[yp * size + x] - heights[ym * size + x]) * strength;

          let nx = -dX;
          let ny = -dY;
          let nz = 1.0;
          const invLen = 1 / Math.hypot(nx, ny, nz);
          nx *= invLen;
          ny *= invLen;
          nz *= invLen;

          const idx = (y * size + x) * 4;
          data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
          data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
          data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
          data[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 4;
    texture.colorSpace = THREE.NoColorSpace;
    texture.needsUpdate = true;
    return texture;
  }

  public setWaveIntensity(intensity: number): void {
    this.material.uniforms.uWaveIntensity.value = THREE.MathUtils.clamp(intensity, 0.2, 2.0);
  }

  /** Updates the boat's inverse world matrix so ocean fragments inside the hollow hull are discarded. */
  public setBoatHullMask(invMatrix: THREE.Matrix4 | null): void {
    if (invMatrix) {
      (this.material.uniforms.uBoatInvMatrix.value as THREE.Matrix4).copy(invMatrix);
      this.material.uniforms.uBoatMaskEnabled.value = 1.0;
    } else {
      this.material.uniforms.uBoatMaskEnabled.value = 0.0;
    }
  }

  /** Updates high-pressure fishing light position, warmed intensity (0..1), and glow radius on the sea shader. */
  public setBoatFishingLight(worldPos: THREE.Vector3, intensity: number, radius: number): void {
    (this.material.uniforms.uBoatLightPos.value as THREE.Vector3).copy(worldPos);
    this.material.uniforms.uBoatLightIntensity.value = THREE.MathUtils.clamp(intensity, 0, 1);
    this.material.uniforms.uBoatLightRadius.value = Math.max(radius, 1);
  }

  public update(
    elapsedSeconds: number,
    camera: THREE.Camera,
    lighting: SkyLightingState,
  ): void {
    // Snap ocean grid strictly to exact integer multiples of cellSize to eliminate vertex swimming
    this.mesh.position.x = Math.floor(camera.position.x / this.cellSize) * this.cellSize;
    this.mesh.position.z = Math.floor(camera.position.z / this.cellSize) * this.cellSize;

    const u = this.material.uniforms;
    u.uTime.value = elapsedSeconds;
    (u.uCameraXZ.value as THREE.Vector2).set(camera.position.x, camera.position.z);

    if (lighting.envMap) {
      u.uEnvMap.value = lighting.envMap;
      u.uHasEnvMap.value = 1.0;
    } else {
      u.uHasEnvMap.value = 0.0;
    }

    (u.uLightDir.value as THREE.Vector3).copy(lighting.primaryLightDirection);
    (u.uLightColor.value as THREE.Color).copy(lighting.primaryLightColor);
    u.uLightIntensity.value = lighting.primaryLightIntensity;

    (u.uSkyZenithColor.value as THREE.Color).copy(lighting.skyZenithColor);
    (u.uSkyHorizonColor.value as THREE.Color).copy(lighting.skyHorizonColor);
    (u.uFogColor.value as THREE.Color).copy(lighting.fogColor);
    u.uFogDensity.value = lighting.fogDensity;
    u.uDayFactor.value = lighting.dayFactor;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.detailNormalTexture.dispose();
  }
}
