import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  LocalVesselOutgoingState,
  WorldSnapshotPacket,
} from '../../network/MultiplayerClient';
import type {
  AudioSettings,
  CameraMode,
  EngineMetrics,
  EnvironmentState,
  FishSpeciesId,
  GraphicsQuality,
  PlayerCareerStats,
  RescuePhase,
  TripSummaryData,
  UpgradeCategoryId,
  UpgradeLevel,
  VhfChatMessage,
  WeatherStateId,
} from '../../types/environment';
import { SosFlareVisual } from '../effects/SosFlareVisual';
import { WakeSystem } from '../effects/WakeSystem';
import { createBoatVisualRig, type BoatVisualRig } from '../entities/BoatModel';
import { STEEL_TRAWLER_DIMENSIONS } from '../entities/SteelTrawlerModel';
import { FishSystem } from '../entities/FishSystem';
import { NpcFleetSystem } from '../entities/NpcFleetSystem';
import { OceanSystem } from '../environment/OceanSystem';
import { PortLifeSystem } from '../environment/PortLifeSystem';
import { PORT_DOCKING_ZONE, PORT_NAME, PortSystem } from '../environment/PortSystem';
import { SkySystem } from '../environment/SkySystem';
import { WeatherSystem } from '../environment/WeatherSystem';
import { RemoteBoatsManager } from '../multiplayer/RemoteBoatsManager';
import { BoatController } from '../physics/BoatController';
import { BuoyancySystem, type BuoyancyHorizontalPose } from '../physics/BuoyancySystem';
import { CollisionSystem, type TetheredColliderState } from '../physics/CollisionSystem';
import { AudioSystem } from '../systems/AudioSystem';
import { EconomyResourceSystem } from '../systems/EconomyResourceSystem';
import { FishingLightSystem } from '../systems/FishingLightSystem';
import { ProgressionSystem } from '../systems/ProgressionSystem';
import { PurseSeineSystem } from '../systems/PurseSeineSystem';
import { RescueSystem, type TowableVesselTarget } from '../systems/RescueSystem';
import {
  clearPlayerSave,
  loadPlayerSave,
  writePlayerSave,
  type PlayerSaveData,
} from '../systems/SaveSystem';
import { UpgradeSystem } from '../systems/UpgradeSystem';
import { getHarborCalmFactor, getWaveHeightAndNormal } from '../utils/WaveMath';

export interface GameEngineOptions {
  container: HTMLElement;
  initialEnvironment?: Partial<EnvironmentState>;
  initialShowBuoyancyDebug?: boolean;
  isMobile?: boolean;
  /** 'offline' loads/writes localStorage; 'cloud' isolates from localStorage and waits for Server save */
  initialStorageMode?: 'offline' | 'cloud';
  onMetrics?: (metrics: EngineMetrics) => void;
  onToggleSonar?: () => void;
  onAudioSettingsChange?: (settings: AudioSettings) => void;
  onSaveData?: (data: PlayerSaveData, manual: boolean) => void;
  onLocalHornChange?: (active: boolean) => void;
  onLocalImmediateSync?: () => void;
  onVoicePttChange?: (active: boolean) => void;
  onTriggerTrade?: () => void;
  onOpenChat?: () => void;
  onToggleLeaderboard?: () => void;
  onOnlineRescueComplete?: (mode: 'REFUEL_AT_SEA' | 'TOW_TO_PORT', wasHullFailure: boolean) => void;
  onNpcVhfMessage?: (msg: VhfChatMessage) => void;
  /** Local VHF feed announcements (2-phase Market Surge & local Golden School NPC callouts) */
  onLocalVhfAnnouncement?: (msg: VhfChatMessage) => void;
  onTripSummary?: (summary: TripSummaryData) => void;
  onLocalSosStart?: (reason: string) => void;
  onLocalSosCancel?: () => void;
  onLocalTowStateChange?: (active: boolean) => void;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);
/** 1 full in-game day (24h) = 12 real minutes (720 seconds) */
const TIME_OF_DAY_HOURS_PER_SEC = 24 / 720;
const DEFAULT_START_TIME_HOURS = 17.25; // 17:15 late afternoon heading into sunset & night fishing

interface ChannelBuoySpec {
  x: number;
  z: number;
  isStarboardGreen: boolean;
}

/** 5 alternating red/green channel navigation buoys (45m–245m ahead) for speed & slalom feel */
const CHANNEL_BUOY_SPECS: readonly ChannelBuoySpec[] = [
  { x: -12, z: -45, isStarboardGreen: false },
  { x: 14, z: -95, isStarboardGreen: true },
  { x: -16, z: -145, isStarboardGreen: false },
  { x: 15, z: -195, isStarboardGreen: true },
  { x: -10, z: -245, isStarboardGreen: false },
];

interface ChannelBuoysSystem {
  entries: { group: THREE.Group; collider: TetheredColliderState; isStarboardGreen: boolean }[];
  dispose: () => void;
}

function wrapAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export class GameEngine {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;

  private readonly skySystem: SkySystem;
  private readonly oceanSystem: OceanSystem;
  private readonly weatherSystem: WeatherSystem;
  private readonly portSystem: PortSystem;
  private readonly portLifeSystem: PortLifeSystem;
  private readonly boatRig: BoatVisualRig;
  private readonly boatController: BoatController;
  private readonly buoyancySystem: BuoyancySystem;
  private readonly collisionSystem: CollisionSystem;
  private readonly fishingLightSystem: FishingLightSystem;
  private readonly fishSystem: FishSystem;
  private readonly purseSeineSystem: PurseSeineSystem;
  private readonly economySystem: EconomyResourceSystem;
  private readonly upgradeSystem: UpgradeSystem;
  private readonly progressionSystem: ProgressionSystem;
  private readonly rescueSystem: RescueSystem;
  private readonly audioSystem: AudioSystem;
  private readonly wakeSystem: WakeSystem;
  private readonly localSosFlare: SosFlareVisual;
  private readonly remoteBoatsManager: RemoteBoatsManager;
  private readonly npcFleetSystem: NpcFleetSystem;
  private readonly playerTowTarget: TowableVesselTarget;
  private readonly playerBowAttachLocal = new THREE.Vector3(0, 1.85, -7.45);
  private readonly channelBuoys: ChannelBuoysSystem;
  private readonly sonarBuoyScratch: { x: number; z: number; isStarboardGreen: boolean }[] = [];

  private readonly boatInvMatrix = new THREE.Matrix4();
  private readonly steelMaskScaleMatrix = new THREE.Matrix4().makeScale(
    1 / STEEL_TRAWLER_DIMENSIONS.maskScaleX,
    1 / STEEL_TRAWLER_DIMENSIONS.maskScaleY,
    1 / STEEL_TRAWLER_DIMENSIONS.maskScaleZ,
  );
  private readonly buoyNormal = new THREE.Vector3(0, 1, 0);
  private readonly buoyWaveQuat = new THREE.Quaternion();
  private readonly buoyImpactQuat = new THREE.Quaternion();
  private readonly buoyImpactEuler = new THREE.Euler(0, 0, 0, 'XYZ');
  private readonly buoyHeights: number[] = [];
  private readonly chaseLookTarget = new THREE.Vector3();
  private readonly chaseDesiredPos = new THREE.Vector3();

  private readonly resizeObserver: ResizeObserver;
  private readonly onMetrics?: (metrics: EngineMetrics) => void;
  private readonly onAudioSettingsChange?: (settings: AudioSettings) => void;
  private readonly onSaveData?: (data: PlayerSaveData, manual: boolean) => void;
  private readonly onLocalHornChange?: (active: boolean) => void;
  private readonly onLocalImmediateSync?: () => void;
  private readonly onTripSummary?: (summary: TripSummaryData) => void;
  private readonly onLocalSosStart?: (reason: string) => void;
  private readonly onLocalSosCancel?: () => void;
  private readonly onLocalTowStateChange?: (active: boolean) => void;
  private localSosActive = false;
  private localSosReason = '';
  private localSosElapsedSec = 0;
  private lastSyncedTowingActive = false;
  private sonarVisible = true;
  private multiplayerSyncActive = false;
  private lastRescuePhase: RescuePhase = 'IDLE';

  // Camera state (Mode 1: Chase default, Mode 2: Free OrbitControls)
  private cameraMode: CameraMode = 'chase';
  private chaseHeading = 0;
  private chaseDistance = 24.5;
  private chasePitch = 0.31; // ~18 deg elevation (~8.5m height at 24.5m distance)
  private chaseYawOffset = 0;
  private chaseDragging = false;
  private chaseLastPointerX = 0;
  private chaseLastPointerY = 0;
  private chaseIdleSeconds = 0;
  private readonly activeCanvasPointers = new Map<number, { x: number; y: number }>();
  private lastPinchDistance: number | null = null;
  private cameraShakeTimer = 0;
  private cameraShakeDuration = 0.45;
  private cameraShakeStrength = 0;
  private prevBoatX = 0;
  private prevBoatZ = 0;

  private rafId: number | null = null;
  private disposed = false;
  private lastTimestamp = 0;
  private elapsedSeconds = 0;

  private fpsFrameCount = 0;
  private fpsAccumSeconds = 0;
  private lastReportedFps = 60;
  private lastReportedFrameMs = 16.7;
  private telemetryDirty = false;

  private waveIntensity = 1.0;
  private manualWaveOverride: number | null = null;
  private timeOfDay = DEFAULT_START_TIME_HOURS;
  private timePaused = false;
  private graphicsQuality: GraphicsQuality = 'smooth';
  private isDocked = false;
  private externalControlsLocked = false;
  // 5-second boat-to-boat collision immunity on spawn / undock so co-located accounts can separate smoothly
  private boatCollisionGraceTimer = 5.0;

  // Live upgraded gameplay parameters + Career stats & Auto-save tracking
  private activeLightGatherMult = 1.0;
  private activeSonarRange = 200;
  private activeSonarLevel: UpgradeLevel = 1;
  private storageMode: 'offline' | 'cloud' = 'offline';
  private cloudSaveReady = true;
  private currentBoatCode = 'NA-90268-TS';
  private autoSaveTimer = 0;
  private saveSeq = 0;
  private savedAtIso: string | null = null;
  private stats: PlayerCareerStats = {
    totalFishCaughtKg: 0,
    totalMoneyEarnedVnd: 0,
    totalHauls: 0,
  };

  constructor(options: GameEngineOptions) {
    this.container = options.container;
    this.onMetrics = options.onMetrics;
    this.onAudioSettingsChange = options.onAudioSettingsChange;
    this.onSaveData = options.onSaveData;
    this.onLocalHornChange = options.onLocalHornChange;
    this.onLocalImmediateSync = options.onLocalImmediateSync;
    this.onTripSummary = options.onTripSummary;
    this.onLocalSosStart = options.onLocalSosStart;
    this.onLocalSosCancel = options.onLocalSosCancel;
    this.onLocalTowStateChange = options.onLocalTowStateChange;
    this.audioSystem = new AudioSystem();

    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);

    // 1. Renderer with ACES Filmic Tone Mapping & iGPU-friendly capped pixelRatio (1.0 smooth / 1.5 high)
    this.graphicsQuality = options.initialEnvironment?.graphicsQuality ?? 'smooth';
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(this.getEffectivePixelRatio());
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.72;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    this.container.appendChild(this.renderer.domElement);

    // 2. Scene & Camera
    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(54, width / height, 0.5, 14000);
    this.camera.position.set(0, 9.2, 24.5);

    // 3. Free OrbitControls (active only when cameraMode === 'free')
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 1.8, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = 6;
    this.controls.maxDistance = 300;
    this.controls.maxPolarAngle = Math.PI * 0.494;
    this.controls.enabled = false; // Default starts in Chase Camera mode
    this.controls.update();

    // Attach Chase Camera mouse & multi-touch (1-finger orbit + 2-finger pinch zoom) listeners
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.handleChasePointerDown);
    window.addEventListener('pointermove', this.handleChasePointerMove);
    window.addEventListener('pointerup', this.handleChasePointerUp);
    window.addEventListener('pointercancel', this.handleChasePointerUp);
    dom.addEventListener('wheel', this.handleChaseWheel, { passive: false });
    dom.addEventListener('contextmenu', this.handleContextMenu);

    // 4. Environment systems: Sky (cached PMREM CubeMap) & Ocean (Gerstner + Hull Mask)
    this.skySystem = new SkySystem(this.scene, this.renderer);
    this.oceanSystem = new OceanSystem();
    this.scene.add(this.oceanSystem.mesh);

    // 5. Vietnamese 16m Wooden Purse-Seine Vessel + Helm Controller + 8-Point Buoyancy + Wake
    this.boatRig = createBoatVisualRig({ registrationNumber: 'NA-90268-TS' });
    this.boatRig.root.position.set(0, 0, 0);
    this.scene.add(this.boatRig.root);

    this.boatController = new BoatController(this.boatRig, {
      onToggleCamera: () => this.toggleCameraMode(),
      onToggleLights: () => this.toggleFishingLights(),
      onToggleSonar: options.onToggleSonar,
      onPurseSeineAction: () => this.triggerPurseSeineAction(),
      onPurseSeineCancel: () => this.cancelPurseSeine(),
      onToggleDock: () => this.toggleDock(),
      onHornChange: (active) => this.setHornActive(active),
      onToggleMute: () => this.toggleAudioMute(),
      onVoicePttChange: options.onVoicePttChange,
      onTriggerTrade: options.onTriggerTrade,
      onOpenChat: options.onOpenChat,
      onToggleLeaderboard: options.onToggleLeaderboard,
    });
    this.buoyancySystem = new BuoyancySystem(this.boatRig);
    this.collisionSystem = new CollisionSystem(this.scene);
    this.portSystem = new PortSystem(this.scene, this.collisionSystem);
    this.portLifeSystem = new PortLifeSystem(this.scene);
    this.fishingLightSystem = new FishingLightSystem(this.boatRig);
    this.fishSystem = new FishSystem(this.scene);
    this.purseSeineSystem = new PurseSeineSystem(
      this.scene,
      this.boatRig,
      this.boatController,
      this.fishSystem,
    );

    this.wakeSystem = new WakeSystem(this.scene);
    this.localSosFlare = new SosFlareVisual(this.scene);
    this.remoteBoatsManager = new RemoteBoatsManager(this.scene);
    this.npcFleetSystem = new NpcFleetSystem(this.scene);
    this.npcFleetSystem.setOnNpcVhfMessage((msg) => {
      options.onNpcVhfMessage?.(msg);
    });
    this.npcFleetSystem.setOnNpcRescuedPlayer((npcBoatCode, npcName) => {
      this.cancelLocalSos(false);
      this.economySystem.applyFieldSosRescue(
        0.4,
        40,
        `Tàu địa phương ${npcBoatCode} (${npcName})`,
      );
      this.boatController.setFuelDisabled(false);
      this.boatController.setControlsLocked(false);
      const econNow = this.economySystem.getTelemetry();
      this.boatController.setSpeedLimitMultiplier(econNow.hullDamagedSlowdown ? 0.75 : 1.0);
      this.audioSystem.playPortAction('fuel');
      this.saveProgressNow(false);
      this.telemetryDirty = true;
    });

    // 6. 5 Red/Green Channel Navigation Buoys registered as physical tethered colliders
    this.channelBuoys = this.createChannelBuoys();
    this.setShowBuoyancyDebug(options.initialShowBuoyancyDebug ?? false);

    // Apply initial environment parameters (defaults to 17:15 approaching sunset)
    const initialTime = options.initialEnvironment?.timeOfDay ?? DEFAULT_START_TIME_HOURS;
    const initialPaused = options.initialEnvironment?.timePaused ?? false;
    const initialWave = options.initialEnvironment?.waveIntensity ?? 1.0;

    this.economySystem = new EconomyResourceSystem(initialTime, (announcementText) => {
      options.onLocalVhfAnnouncement?.({
        id: `market_vhf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        playerId: 0,
        displayName: 'Ban Quản Lý Chợ Cá',
        boatCode: 'QUỲNH-LẬP',
        text: announcementText,
        timestamp: Date.now(),
        system: true,
      });
      this.audioSystem.playVhfSquelch();
      this.telemetryDirty = true;
    });
    this.fishSystem.setGoldenEventCallbacks({
      onSpawned: (info) => {
        const calloutMsg = this.npcFleetSystem.buildGoldenSchoolCallout(info);
        options.onLocalVhfAnnouncement?.(calloutMsg);
        this.audioSystem.playVhfSquelch();
        this.economySystem.emitSystemAlert(
          'success',
          `✨ Luồng Cá Hoàng Kim (${info.speciesName} ×1.8) vừa xuất hiện phía ${info.bearingLabel} (~${info.distanceFromPort}m) — Nhìn đàn hải âu trên trời!`,
        );
        this.telemetryDirty = true;
      },
      onExpired: () => {
        this.economySystem.emitSystemAlert(
          'info',
          '🕊️ Đàn hải âu đã bay đi — Luồng Cá Hoàng Kim vừa lặn xuống biển sâu.',
        );
        this.telemetryDirty = true;
      },
    });
    this.weatherSystem = new WeatherSystem(
      this.scene,
      {
        onWeatherAlert: (severity, message) => {
          this.economySystem.emitSystemAlert(severity, message);
          this.telemetryDirty = true;
        },
        onLightningStrike: (strike) => {
          this.audioSystem.triggerLightningThunder(strike.intensity, strike.delaySec, () => {
            if (strike.intensity >= 0.85) {
              this.triggerCameraShake(0.45, 0.34 * strike.intensity);
            }
          });
        },
      },
      options.isMobile ?? false,
    );
    this.upgradeSystem = new UpgradeSystem();
    this.progressionSystem = new ProgressionSystem();
    this.purseSeineSystem.setOnCatchAdded(
      (addedKg, prevKg, newKg, clipped, addedBySpeciesKg, addedGoldenBySpeciesKg) => {
        if (addedKg > 0 || clipped) {
          this.economySystem.onFishCaught(addedKg, prevKg, newKg, clipped);
        }
        this.audioSystem.playHaulComplete(addedKg > 0);
        const highlights =
          addedKg > 0
            ? this.progressionSystem.recordHaul(addedBySpeciesKg, addedGoldenBySpeciesKg)
            : [];
        if (addedKg > 0) {
          this.fishSystem.clearStarterTargetHighlight();
          // Juicy short camera shake + achievement chime when unlocking a new species or beating a kg record
          this.triggerCameraShake(0.32, Math.min(0.24, 0.11 + addedKg * 0.00028));
          const caughtGoldenTotal =
            addedGoldenBySpeciesKg.ca_com +
            addedGoldenBySpeciesKg.ca_nuc +
            addedGoldenBySpeciesKg.ca_trich +
            addedGoldenBySpeciesKg.ca_ngu;
          if (highlights.length > 0 || caughtGoldenTotal > 0) {
            this.audioSystem.playPortAction('upgrade');
          }
          this.npcFleetSystem.notifyPlayerCatchAchievement(
            this.currentBoatCode,
            addedKg,
            highlights,
            this.boatController.state.x,
            this.boatController.state.z,
          );
          this.stats.totalHauls += 1;
          this.stats.totalFishCaughtKg += addedKg;
          this.saveProgressNow(false);
        }
        this.telemetryDirty = true;
        return highlights;
      },
    );

    this.playerTowTarget = {
      getPosition: () => ({
        x: this.boatController.state.x,
        z: this.boatController.state.z,
        yaw: this.boatController.state.yaw,
      }),
      getBowAttachWorldPosition: (out: THREE.Vector3) =>
        out.copy(this.playerBowAttachLocal).applyMatrix4(this.boatRig.root.matrixWorld),
      applyTowMotion: (x: number, z: number, yaw: number, forwardSpeed: number) => {
        this.boatController.applyTowMotion(x, z, yaw, forwardSpeed);
      },
    };

    this.rescueSystem = new RescueSystem(this.scene, {
      onSeaRefuelComplete: () => {
        this.economySystem.applySeaRefuel();
        this.boatController.setFuelDisabled(false);
        this.boatController.setControlsLocked(false);
        if (this.storageMode === 'cloud' && options.onOnlineRescueComplete) {
          options.onOnlineRescueComplete('REFUEL_AT_SEA', false);
        } else {
          this.saveProgressNow(false);
        }
        this.telemetryDirty = true;
      },
      onTowComplete: (wasHullFailure: boolean) => {
        const lostKg = wasHullFailure ? this.purseSeineSystem.applyHoldLossFraction(0.4) : 0;
        const remainingHoldKg = this.purseSeineSystem.getHoldState().usedKg;
        this.economySystem.applyTowArrival(wasHullFailure, lostKg, remainingHoldKg);
        this.boatController.setFuelDisabled(false);
        this.boatController.setControlsLocked(false);
        this.boatController.setSpeedLimitMultiplier(wasHullFailure ? 0.75 : 1.0);
        if (this.storageMode === 'cloud' && options.onOnlineRescueComplete) {
          options.onOnlineRescueComplete('TOW_TO_PORT', wasHullFailure);
        } else {
          this.saveProgressNow(false);
        }
        this.telemetryDirty = true;
      },
    });

    this.setTimePaused(initialPaused);
    this.setTimeOfDay(initialTime);
    this.waveIntensity = THREE.MathUtils.clamp(initialWave, 0.2, 2.0);
    this.oceanSystem.setWaveIntensity(this.waveIntensity);
    this.manualWaveOverride = null;

    // Strictly isolate Offline localStorage from Cloud sessions:
    // Only load Offline localStorage when booting in 'offline' mode.
    this.storageMode = options.initialStorageMode ?? 'offline';
    this.cloudSaveReady = this.storageMode === 'offline';

    if (this.storageMode === 'offline') {
      const loadedSave = loadPlayerSave();
      if (loadedSave) {
        this.applySaveSnapshot(loadedSave);
      } else {
        this.applyAllUpgrades();
      }
    } else {
      this.applyAllUpgrades();
    }

    // 7. Responsive resize handling
    this.resizeObserver = new ResizeObserver(() => {
      this.handleResize();
    });
    this.resizeObserver.observe(this.container);

    // Start 60 FPS loop
    this.lastTimestamp = performance.now();
    this.rafId = requestAnimationFrame(this.animate);
  }

  private createChannelBuoys(): ChannelBuoysSystem {
    const makeStripedTexture = (topColor: string): THREE.CanvasTexture => {
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = topColor;
        ctx.fillRect(0, 0, 64, 28);
        ctx.fillStyle = '#f1f5f9';
        ctx.fillRect(0, 28, 64, 10);
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(0, 38, 64, 26);
      }
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    };

    const redTex = makeStripedTexture('#dc2626');
    const greenTex = makeStripedTexture('#15803d');

    const sphereGeo = new THREE.SphereGeometry(1.05, 18, 14);
    const mastGeo = new THREE.CylinderGeometry(0.06, 0.09, 1.85, 8);
    const beaconGeo = new THREE.SphereGeometry(0.18, 10, 8);

    const redHullMat = new THREE.MeshStandardMaterial({
      map: redTex,
      roughness: 0.48,
      metalness: 0.08,
      envMapIntensity: 0.7,
    });
    const greenHullMat = new THREE.MeshStandardMaterial({
      map: greenTex,
      roughness: 0.48,
      metalness: 0.08,
      envMapIntensity: 0.7,
    });
    const mastMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.45,
      metalness: 0.45,
    });
    const redBeaconMat = new THREE.MeshStandardMaterial({
      color: 0xff4d4d,
      emissive: 0xef4444,
      emissiveIntensity: 2.2,
      roughness: 0.2,
    });
    const greenBeaconMat = new THREE.MeshStandardMaterial({
      color: 0x4ade80,
      emissive: 0x22c55e,
      emissiveIntensity: 2.2,
      roughness: 0.2,
    });

    const entries: {
      group: THREE.Group;
      collider: TetheredColliderState;
      isStarboardGreen: boolean;
    }[] = [];

    CHANNEL_BUOY_SPECS.forEach((spec, index) => {
      const group = new THREE.Group();
      group.position.set(spec.x, 0, spec.z);

      const hull = new THREE.Mesh(sphereGeo, spec.isStarboardGreen ? greenHullMat : redHullMat);
      hull.castShadow = true;
      hull.receiveShadow = true;
      group.add(hull);

      const mast = new THREE.Mesh(mastGeo, mastMat);
      mast.position.y = 1.65;
      group.add(mast);

      const beacon = new THREE.Mesh(
        beaconGeo,
        spec.isStarboardGreen ? greenBeaconMat : redBeaconMat,
      );
      beacon.position.y = 2.62;
      group.add(beacon);

      const collider = this.collisionSystem.addTetheredCollider({
        id: `channel_buoy_${index + 1}`,
        anchorX: spec.x,
        anchorZ: spec.z,
        radius: 1.15,
        maxTetherLength: 10.0,
        massKg: 320,
      });

      this.scene.add(group);
      entries.push({ group, collider, isStarboardGreen: spec.isStarboardGreen });
      this.buoyHeights.push(0);
      this.sonarBuoyScratch.push({
        x: spec.x,
        z: spec.z,
        isStarboardGreen: spec.isStarboardGreen,
      });
    });

    return {
      entries,
      dispose: () => {
        for (const entry of entries) {
          this.scene.remove(entry.group);
        }
        sphereGeo.dispose();
        mastGeo.dispose();
        beaconGeo.dispose();
        redHullMat.dispose();
        greenHullMat.dispose();
        mastMat.dispose();
        redBeaconMat.dispose();
        greenBeaconMat.dispose();
        redTex.dispose();
        greenTex.dispose();
      },
    };
  }

  private readonly handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly handleChasePointerDown = (e: PointerEvent): void => {
    if (this.cameraMode !== 'chase') return;
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
    this.activeCanvasPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.chaseDragging = true;
    this.chaseIdleSeconds = 0;

    if (this.activeCanvasPointers.size === 1) {
      this.chaseLastPointerX = e.clientX;
      this.chaseLastPointerY = e.clientY;
      this.lastPinchDistance = null;
    } else if (this.activeCanvasPointers.size === 2) {
      const pts = Array.from(this.activeCanvasPointers.values());
      this.lastPinchDistance = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  };

  private readonly handleChasePointerMove = (e: PointerEvent): void => {
    if (!this.chaseDragging || this.cameraMode !== 'chase') return;
    if (!this.activeCanvasPointers.has(e.pointerId)) return;

    this.activeCanvasPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.chaseIdleSeconds = 0;

    if (this.activeCanvasPointers.size === 2) {
      // 2-Finger Pinch-to-Zoom on mobile/touchscreen
      const pts = Array.from(this.activeCanvasPointers.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (this.lastPinchDistance !== null) {
        const delta = this.lastPinchDistance - dist;
        this.chaseDistance = THREE.MathUtils.clamp(
          this.chaseDistance + delta * 0.085,
          12,
          45,
        );
      }
      this.lastPinchDistance = dist;
      return;
    }

    if (this.activeCanvasPointers.size === 1) {
      const dx = e.clientX - this.chaseLastPointerX;
      const dy = e.clientY - this.chaseLastPointerY;
      this.chaseLastPointerX = e.clientX;
      this.chaseLastPointerY = e.clientY;

      this.chaseYawOffset = wrapAngleRad(this.chaseYawOffset - dx * 0.0055);
      this.chasePitch = THREE.MathUtils.clamp(this.chasePitch + dy * 0.0042, 0.09, 1.12);
    }
  };

  private readonly handleChasePointerUp = (e: PointerEvent): void => {
    this.activeCanvasPointers.delete(e.pointerId);
    if (this.activeCanvasPointers.size === 0) {
      this.chaseDragging = false;
      this.lastPinchDistance = null;
    } else if (this.activeCanvasPointers.size === 1) {
      // Seamless handoff from 2-finger pinch back to 1-finger orbit without camera jump
      const [rem] = Array.from(this.activeCanvasPointers.values());
      this.chaseLastPointerX = rem.x;
      this.chaseLastPointerY = rem.y;
      this.lastPinchDistance = null;
    }
  };

  private readonly handleChaseWheel = (e: WheelEvent): void => {
    if (this.cameraMode !== 'chase') return;
    e.preventDefault();
    this.chaseDistance = THREE.MathUtils.clamp(
      this.chaseDistance + e.deltaY * 0.018,
      12,
      45,
    );
  };

  public setCameraMode(mode: CameraMode): void {
    if (this.disposed || this.cameraMode === mode) return;
    this.cameraMode = mode;
    this.chaseDragging = false;

    const bx = this.boatController.state.x;
    const by = this.buoyancySystem.state.y;
    const bz = this.boatController.state.z;

    if (mode === 'free') {
      this.controls.target.set(bx, by + 1.8, bz);
      this.controls.enabled = true;
      this.controls.update();
    } else {
      this.controls.enabled = false;
      // Smoothly adopt current viewing angle into Chase offset so toggling feels seamless
      const dx = this.camera.position.x - bx;
      const dy = this.camera.position.y - (by + 2.2);
      const dz = this.camera.position.z - bz;
      const dist = Math.hypot(dx, dy, dz);
      this.chaseDistance = THREE.MathUtils.clamp(dist, 12, 45);
      this.chasePitch = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(dy / Math.max(dist, 1), 0.09, 0.9)), 0.09, 1.12);
      const currentCamAngle = Math.atan2(dx, dz);
      this.chaseHeading = this.boatController.state.yaw;
      this.chaseYawOffset = wrapAngleRad(currentCamAngle - this.chaseHeading);
      this.chaseIdleSeconds = 0;
    }
  }

  public toggleCameraMode(): void {
    this.setCameraMode(this.cameraMode === 'chase' ? 'free' : 'chase');
  }

  public setTimeOfDay(hours: number): void {
    if (this.disposed) return;
    this.timeOfDay = ((hours % 24) + 24) % 24;
    this.applySkyTime(this.timeOfDay);
  }

  public setTimePaused(paused: boolean): void {
    if (this.disposed) return;
    this.timePaused = paused;
  }

  public toggleFishingLights(): void {
    if (this.disposed) return;
    // Block turning lights ON when Diesel tank is completely empty
    if (!this.fishingLightSystem.isOn && this.economySystem.getTelemetry().fuelOut) {
      return;
    }
    this.fishingLightSystem.toggle();
    this.audioSystem.playFishingLightSwitch(this.fishingLightSystem.isOn);
    this.onLocalImmediateSync?.();
    this.telemetryDirty = true;
  }

  public getAudioSettings(): AudioSettings {
    return this.audioSystem.getSettings();
  }

  public updateAudioSettings(partial: Partial<AudioSettings>): AudioSettings {
    const next = this.audioSystem.updateSettings(partial);
    this.onAudioSettingsChange?.(next);
    return next;
  }

  public toggleAudioMute(): AudioSettings {
    const wasMuted = this.audioSystem.getSettings().muted;
    const next = wasMuted ? this.audioSystem.playTestBeep() : this.audioSystem.toggleMute();
    this.onAudioSettingsChange?.(next);
    return next;
  }

  public playAudioTestBeep(): AudioSettings {
    const next = this.audioSystem.playTestBeep();
    this.onAudioSettingsChange?.(next);
    return next;
  }

  public setHornActive(active: boolean): void {
    if (this.disposed) return;
    const effective = active && !this.isDocked;
    this.audioSystem.setHornActive(effective);
    this.onLocalHornChange?.(effective);
  }

  private isLocalTowingActive(): boolean {
    const tel = this.rescueSystem.getTelemetry();
    return tel.mode === 'TOW_TO_PORT' && tel.phase !== 'IDLE' && tel.phase !== 'DEPARTING';
  }

  /** Builds a compact outgoing state snapshot for the 10 Hz Multiplayer WebSocket sender. */
  public getLocalMultiplayerState(): LocalVesselOutgoingState {
    const levels = this.upgradeSystem.getLevels();
    const ps = this.purseSeineSystem.getTelemetry();
    const rawPts = this.purseSeineSystem.getNetWorldPoints();
    const netPoints: [number, number][] =
      ps.phase === 'IDLE' ? [] : rawPts.map((pt) => [pt.x, pt.z]);

    return {
      x: this.boatController.state.x,
      z: this.boatController.state.z,
      yaw: this.boatController.state.yaw,
      speed: this.boatController.state.forwardSpeed,
      throttle: this.boatController.state.throttle,
      rudder: this.boatController.state.rudder,
      lightOn: this.fishingLightSystem.isOn,
      lightsLevel: levels.lights,
      radarLevel: levels.sonar,
      netState: ps.phase,
      netPoints,
      towingActive: this.isLocalTowingActive(),
    };
  }

  /** Enables or disables Server-authoritative world clock/weather & clears remote vessels when Offline. */
  public setMultiplayerActive(active: boolean): void {
    if (this.disposed) return;
    this.multiplayerSyncActive = active;
    this.weatherSystem.setExternalControl(active);
    if (!active) {
      this.remoteBoatsManager.clearAll();
      this.npcFleetSystem.syncTargetNpcCount(0);
      this.npcFleetSystem.setBanterHostEnabled(true);
    } else {
      this.npcFleetSystem.syncTargetNpcCount(this.remoteBoatsManager.getRemoteCount());
    }
    this.telemetryDirty = true;
  }

  /** Sets whether this client is the elected Multiplayer Host for ambient NPC VHF banter scripts. */
  public setNpcBanterHostEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.npcFleetSystem.setBanterHostEnabled(enabled);
  }

  /** Applies a 10 Hz WORLD_SNAPSHOT from the Quarkus WebSocket server (remote boats + shared clock/weather). */
  public applyMultiplayerSnapshot(
    snapshot: WorldSnapshotPacket,
    localPlayerId: number | string | null = null,
  ): void {
    if (this.disposed) return;
    this.remoteBoatsManager.applySnapshot(snapshot.players, localPlayerId);
    this.npcFleetSystem.syncTargetNpcCount(this.remoteBoatsManager.getRemoteCount());

    // Clean 1-way authoritative time sync from Server when Online (never fight local clock!)
    if (this.multiplayerSyncActive && !this.timePaused) {
      let diff = ((snapshot.timeOfDay - this.timeOfDay + 36) % 24) - 12;
      if (diff < -12) diff += 24;
      if (Math.abs(diff) > 0.5) {
        this.timeOfDay = ((snapshot.timeOfDay % 24) + 24) % 24;
        this.applySkyTime(this.timeOfDay);
      } else if (Math.abs(diff) > 0.02) {
        this.timeOfDay = (((this.timeOfDay + diff * 0.28) % 24) + 24) % 24;
        this.applySkyTime(this.timeOfDay);
      } else {
        this.timeOfDay = (((this.timeOfDay + diff * 0.15) % 24) + 24) % 24;
        this.applySkyTime(this.timeOfDay);
      }
    }

    // Smoothly align shared ocean weather & 45s storm forecast countdown
    if (this.multiplayerSyncActive) {
      this.weatherSystem.syncFromServer(snapshot.weather, snapshot.stormWarningSeconds);
    }
  }

  public removeRemotePlayer(playerId: number | string): void {
    if (this.disposed) return;
    this.remoteBoatsManager.removePlayer(playerId);
    this.npcFleetSystem.syncTargetNpcCount(this.remoteBoatsManager.getRemoteCount());
  }

  /** Plays a distance-attenuated air horn when another vessel blows its horn within 280m. */
  public playRemoteBoatHorn(worldX: number, worldZ: number): void {
    if (this.disposed) return;
    const dx = worldX - this.boatController.state.x;
    const dz = worldZ - this.boatController.state.z;
    this.audioSystem.playRemoteHorn(Math.hypot(dx, dz));
  }

  /** Returns shared WebAudio target for WebRTC VHF Voice Chat (300..3200 Hz + Compressor). */
  public getVoiceAudioTarget(): { ctx: AudioContext; inputNode: AudioNode } | null {
    if (this.disposed) return null;
    return this.audioSystem.getVoiceAudioTarget();
  }

  /** Self-ducks Engine & Ambient audio to 20% while local captain is talking on VHF + plays cue. */
  public setVoiceTransmitting(transmitting: boolean): void {
    if (this.disposed) return;
    this.audioSystem.setVoiceTransmitting(transmitting);
    this.audioSystem.playVhfVoiceCue(transmitting ? 'start' : 'end');
  }

  /** Updates the glowing sound-wave icon above a remote online captain's vessel. */
  public setRemotePlayerSpeaking(playerId: number | string, speaking: boolean): void {
    if (this.disposed) return;
    this.remoteBoatsManager.setPlayerSpeaking(playerId, speaking);
  }

  /** Activates local 3D Red SOS Flare + notifies Online room / NPC rescue clock. */
  public startLocalSos(customReason?: string): void {
    if (this.disposed || this.isDocked || this.rescueSystem.isActive()) return;
    const econ = this.economySystem.getTelemetry();
    const reason =
      customReason?.trim() ||
      (econ.fuelOut
        ? 'Hết dầu'
        : econ.hullPct <= 25
          ? 'Hỏng thân tàu'
          : 'Khẩn cấp');

    this.localSosActive = true;
    this.localSosReason = reason;
    this.localSosElapsedSec = 0;
    this.localSosFlare.setActive(true);
    this.audioSystem.playVhfSquelch();
    this.economySystem.emitSystemAlert(
      'danger',
      `🆘 Đã bắn pháo sáng SOS (${reason})! Các tàu xung quanh & đội tàu Quỳnh Lập đang tiếp nhận tín hiệu.`,
    );
    this.onLocalSosStart?.(reason);
    this.telemetryDirty = true;
  }

  /** Turns off local 3D SOS flare and notifies server when requested. */
  public cancelLocalSos(silent = false): void {
    if (this.disposed || !this.localSosActive) return;
    this.localSosActive = false;
    this.localSosReason = '';
    this.localSosElapsedSec = 0;
    this.localSosFlare.setActive(false);
    if (!silent) {
      this.onLocalSosCancel?.();
    }
    this.telemetryDirty = true;
  }

  /** Called on the distressed vessel when a real online player completes `sos_assist`. */
  public applyPlayerSosRescueReceived(
    rescuerBoatCode: string,
    rescuerName: string,
    serverSave: PlayerSaveData | null,
  ): void {
    if (this.disposed) return;
    this.cancelLocalSos(true);
    if (serverSave) {
      this.applyInPlaceEconomySave(serverSave, 'fuel');
    }
    this.economySystem.applyFieldSosRescue(
      0.45,
      45,
      `Tàu ${rescuerBoatCode} (${rescuerName})`,
    );
    this.boatController.setFuelDisabled(false);
    this.boatController.setControlsLocked(false);
    const econNow = this.economySystem.getTelemetry();
    this.boatController.setSpeedLimitMultiplier(econNow.hullDamagedSlowdown ? 0.75 : 1.0);
    this.audioSystem.playPortAction('upgrade');
    this.telemetryDirty = true;
  }

  /** Called on the rescuer's vessel when `sos_resolved` awards +500,000 VND. */
  public applyPlayerSosRewardReceived(
    targetId: number,
    targetBoatCode: string,
    rewardVnd: number,
    serverSave: PlayerSaveData | null,
  ): void {
    if (this.disposed) return;
    this.remoteBoatsManager.clearRemoteSos(targetId);
    if (serverSave) {
      this.applyInPlaceEconomySave(serverSave, 'upgrade');
    } else {
      this.economySystem.creditBonusReward(rewardVnd, `Ứng cứu tàu ${targetBoatCode}`);
      this.stats.totalMoneyEarnedVnd += rewardVnd;
      this.audioSystem.playPortAction('upgrade');
    }
    this.economySystem.emitSystemAlert(
      'success',
      `🚑 Đã tiếp dầu ứng cứu thành công tàu ${targetBoatCode} (+${rewardVnd.toLocaleString('vi-VN')} đ)!`,
    );
    this.telemetryDirty = true;
  }

  public clearRemoteSos(playerId: number | string): void {
    if (this.disposed) return;
    this.remoteBoatsManager.clearRemoteSos(playerId);
    this.telemetryDirty = true;
  }

  public setRemoteTowingActive(playerId: number | string, active: boolean): void {
    if (this.disposed) return;
    this.remoteBoatsManager.setRemoteTowingActive(playerId, active);
  }

  /** Plays a gentle VHF radio squelch cue when a new Channel 16 text message arrives. */
  public playVhfChatSquelch(): void {
    if (this.disposed) return;
    this.audioSystem.playVhfSquelch();
  }

  /** Lets nearby Nghệ An NPC captains naturally reply when the player chats on VHF Channel 16. */
  public notifyPlayerChatSent(text: string): void {
    if (this.disposed) return;
    const onlineRemotes = this.multiplayerSyncActive ? this.remoteBoatsManager.getRemoteCount() : 0;
    this.npcFleetSystem.handlePlayerChatMessage(
      text,
      this.currentBoatCode,
      onlineRemotes,
      this.boatController.state.x,
      this.boatController.state.z,
    );
  }

  /**
   * Applies an authoritative Server Economy transaction result (sell/refill/upgrade/rescue)
   * IN PLACE without closing PortOverlay or teleporting the vessel.
   */
  public applyInPlaceEconomySave(
    saveData: PlayerSaveData,
    soundKind?: 'sell' | 'fuel' | 'ice' | 'repair' | 'upgrade',
  ): void {
    if (this.disposed) return;
    this.upgradeSystem.setLevels(saveData.upgrades);
    this.upgradeSystem.setShipTier(saveData.shipTier ?? 1);
    this.applyAllUpgrades();
    this.purseSeineSystem.restoreHoldState(
      saveData.cargo.bySpeciesKg,
      saveData.cargo.goldenBySpeciesKg,
    );
    this.economySystem.restoreFromSave({
      money: saveData.money,
      fuel: saveData.fuel,
      ice: saveData.ice,
      hullIntegrity: saveData.hullIntegrity,
      freshnessPct: saveData.cargo.freshnessPct,
      market: saveData.market,
      timeOfDay: this.timeOfDay,
    });
    this.stats = { ...saveData.stats };
    if (saveData.almanac || saveData.dailyOrders) {
      this.progressionSystem.restoreFromSave(saveData.almanac, saveData.dailyOrders);
    }
    this.savedAtIso = saveData.savedAt;
    this.saveSeq += 1;

    const econ = this.economySystem.getTelemetry();
    this.boatController.setFuelDisabled(econ.fuelOut);
    this.boatController.setSpeedLimitMultiplier(econ.hullDamagedSlowdown ? 0.75 : 1.0);

    if (soundKind) {
      this.audioSystem.playPortAction(soundKind);
    }
    this.onLocalImmediateSync?.();
    this.telemetryDirty = true;
  }

  /** Locks/unlocks WASD steering while TradeModal is open without modifying dock state. */
  public setExternalControlsLocked(locked: boolean): void {
    if (this.disposed) return;
    this.externalControlsLocked = locked;
    if (locked) {
      this.boatController.setControlsLocked(true);
    }
  }

  /** Locks/unlocks all ship & HUD hotkeys while VHF Channel 16 text chat is open/focused. */
  public setChatInputLocked(locked: boolean): void {
    if (this.disposed) return;
    this.boatController.setChatLocked(locked);
  }

  public getBoatHorizontalPosition(): { x: number; z: number } {
    return { x: this.boatController.state.x, z: this.boatController.state.z };
  }

  public getNearbyTradeCandidate() {
    if (this.disposed || !this.multiplayerSyncActive || this.isDocked || this.rescueSystem.isActive()) {
      return null;
    }
    return this.remoteBoatsManager.findNearestTradeCandidate(
      this.boatController.state.x,
      this.boatController.state.z,
      40,
    );
  }

  public setThrottleLevel(notchIndex: number): void {
    if (this.disposed) return;
    this.boatController.setThrottleLevel(notchIndex);
    this.telemetryDirty = true;
  }

  public setTouchRudder(dir: -1 | 0 | 1): void {
    if (this.disposed) return;
    this.boatController.setTouchRudder(dir);
  }

  public setSonarVisible(visible: boolean): void {
    this.sonarVisible = visible;
  }

  public unlockAudio(): void {
    if (this.disposed) return;
    this.audioSystem.unlockFromUserGesture();
  }

  private applyAllUpgrades(): void {
    const s = this.upgradeSystem.resolveStats();
    const prevTier = this.boatRig.getShipTier();
    this.boatRig.setShipTier(s.shipTier);
    if (prevTier !== s.shipTier) {
      this.fishingLightSystem.syncToBoatMounts();
      this.playerBowAttachLocal.set(0, s.shipTier === 2 ? 2.4 : 1.85, s.shipTier === 2 ? -9.6 : -7.45);
    }

    this.boatController.applyEngineUpgrade(
      s.maxSpeedMs,
      s.accelMult,
      s.rudderMult,
      s.hullYawRateScale,
    );
    this.buoyancySystem.setStormStabilizer(s.stormStabilizer);
    this.buoyancySystem.setSteelHullRollReduction(s.steelRollReduction);
    this.wakeSystem.setEngineWakeBoost(s.wakeBoost);
    this.fishingLightSystem.applyLightUpgrade(
      s.oceanLightRadius,
      s.fishPullRadius,
      s.lightIntensityMult,
      s.lightCoolColorBlend,
    );
    this.purseSeineSystem.applyUpgrades(
      s.maxNetMeters,
      s.haulDurationSec,
      s.catchRetentionBonus,
      s.fishCapacityKg,
      s.sonarLevel,
      s.catchYieldMult,
      s.waveSlippageProtection,
    );
    this.economySystem.applyUpgrades(
      s.maxFuelLiters,
      s.iceCapacityKg,
      s.fuelBurnMult,
      s.iceMeltMult,
      s.freshnessDecayMult,
      s.chilledFreshnessFloor,
      s.hullRepairCostMult,
      s.portMaintenanceFeeRate,
      s.totalCoreUpgradeLevel,
      s.averageShipLevel,
      s.hullDurabilityMult,
      s.stormDamageMult,
    );
    if (this.boatRig.mounts.radarSpinner) {
      this.boatRig.mounts.radarSpinner.visible = s.showRoofRadar;
    }
    this.activeLightGatherMult = s.gatherSpeedMult;
    this.activeSonarRange = s.sonarRangeMeters;
    this.activeSonarLevel = s.sonarLevel;
  }

  private placeBoatAndCamera(x: number, z: number, yaw: number): void {
    this.boatCollisionGraceTimer = 5.0;
    this.boatController.teleportToDock(x, z, yaw);
    this.prevBoatX = x;
    this.prevBoatZ = z;
    this.chaseHeading = yaw;
    this.chaseYawOffset = 0;

    const horizDist = Math.cos(this.chasePitch) * this.chaseDistance;
    const vertHeight = Math.sin(this.chasePitch) * this.chaseDistance;
    const camX = x + Math.sin(yaw) * horizDist;
    const camZ = z + Math.cos(yaw) * horizDist;
    this.camera.position.set(camX, 2.2 + vertHeight, camZ);
    this.controls.target.set(x, 1.8, z);
    if (this.cameraMode === 'chase') {
      this.camera.lookAt(x - Math.sin(yaw) * 2.5, 2.1, z - Math.cos(yaw) * 2.5);
    } else {
      this.controls.update();
    }
  }

  private applySaveSnapshot(loadedSave: PlayerSaveData): void {
    this.purseSeineSystem.cancelDeployment();
    this.rescueSystem.cancelForReset();
    this.fishingLightSystem.setEnabled(false);
    this.isDocked = false;
    this.boatController.setControlsLocked(false);
    this.manualWaveOverride = null;

    this.upgradeSystem.setLevels(loadedSave.upgrades);
    this.upgradeSystem.setShipTier(loadedSave.shipTier ?? 1);
    this.applyAllUpgrades();
    this.purseSeineSystem.restoreHoldState(
      loadedSave.cargo.bySpeciesKg,
      loadedSave.cargo.goldenBySpeciesKg,
    );
    this.economySystem.restoreFromSave({
      money: loadedSave.money,
      fuel: loadedSave.fuel,
      ice: loadedSave.ice,
      hullIntegrity: loadedSave.hullIntegrity,
      freshnessPct: loadedSave.cargo.freshnessPct,
      market: loadedSave.market,
      timeOfDay: loadedSave.world.timeOfDay,
    });
    this.stats = { ...loadedSave.stats };
    this.progressionSystem.restoreFromSave(loadedSave.almanac, loadedSave.dailyOrders);
    if (this.purseSeineSystem.getHoldState().usedKg === 0) {
      this.fishSystem.ensureStarterSchoolNearChannel();
    } else {
      this.fishSystem.clearStarterTargetHighlight();
    }
    this.savedAtIso = loadedSave.savedAt;
    this.autoSaveTimer = 0;
    this.setTimeOfDay(loadedSave.world.timeOfDay);
    this.weatherSystem.setWeather(loadedSave.world.weather ?? 'BREEZY', true);
    this.placeBoatAndCamera(
      loadedSave.world.boatX,
      loadedSave.world.boatZ,
      loadedSave.world.boatYaw,
    );
    const restoredEcon = this.economySystem.getTelemetry();
    this.boatController.setFuelDisabled(restoredEcon.fuelOut);
    this.boatController.setSpeedLimitMultiplier(restoredEcon.hullDamagedSlowdown ? 0.75 : 1.0);
    this.telemetryDirty = true;
  }

  /** Resets all in-memory game systems to clean Level-1 starter state without touching localStorage. */
  private resetSystemsToStarterState(): void {
    this.purseSeineSystem.cancelDeployment();
    this.purseSeineSystem.clearHold();
    this.rescueSystem.cancelForReset();
    this.fishingLightSystem.setEnabled(false);

    this.isDocked = false;
    this.boatController.setControlsLocked(false);
    this.boatController.setFuelDisabled(false);
    this.boatController.setSpeedLimitMultiplier(1.0);

    this.upgradeSystem.reset();
    this.economySystem.resetToInitial(DEFAULT_START_TIME_HOURS);
    this.weatherSystem.setWeather('BREEZY', true);
    this.manualWaveOverride = null;
    this.applyAllUpgrades();

    this.stats = {
      totalFishCaughtKg: 0,
      totalMoneyEarnedVnd: 0,
      totalHauls: 0,
    };
    this.progressionSystem.reset();
    this.fishSystem.ensureStarterSchoolNearChannel();
    this.savedAtIso = null;
    this.autoSaveTimer = 0;

    this.setTimeOfDay(DEFAULT_START_TIME_HOURS);
    this.placeBoatAndCamera(0, 0, 0);
    this.telemetryDirty = true;
  }

  /**
   * Switches engine into Cloud mode and overwrites 100% of in-memory state from the
   * Server-owned save snapshot. NEVER touches Offline localStorage (`ngudan_lachquen_save_v1`).
   */
  public applyCloudSaveData(saveData: PlayerSaveData, boatCode: string): void {
    if (this.disposed) return;
    this.storageMode = 'cloud';
    this.cloudSaveReady = true;
    this.currentBoatCode = boatCode;
    this.boatRig.setRegistrationNumber(boatCode);
    this.applySaveSnapshot(saveData);
  }

  /**
   * Switches engine back into Offline mode, restores the default boat code, and loads
   * the untouched Offline localStorage save (or clean Level-1 starter if no Offline save exists).
   */
  public restoreOfflineSaveOrDefault(): void {
    if (this.disposed) return;
    this.storageMode = 'offline';
    this.cloudSaveReady = true;
    this.currentBoatCode = 'NA-90268-TS';
    this.boatRig.setRegistrationNumber('NA-90268-TS');
    const offlineSave = loadPlayerSave();
    if (offlineSave) {
      this.applySaveSnapshot(offlineSave);
    } else {
      this.resetSystemsToStarterState();
    }
  }

  /** Repaints the player vessel registration code (e.g. NA-90268-TS) on both hull sides in real time. */
  public setBoatRegistrationNumber(boatCode: string): void {
    if (this.disposed) return;
    this.currentBoatCode = boatCode;
    this.boatRig.setRegistrationNumber(boatCode);
  }

  /** Emits a HUD toast alert (used for Cloud login/sync notifications). */
  public notifySystemAlert(
    severity: 'info' | 'warning' | 'danger' | 'success',
    message: string,
  ): void {
    if (this.disposed) return;
    this.economySystem.emitSystemAlert(severity, message);
    this.telemetryDirty = true;
  }

  /** Builds a clean serializable PlayerSaveData snapshot of the current game state. */
  public getCurrentSaveSnapshot(nowIso = new Date().toISOString()): PlayerSaveData {
    const econ = this.economySystem.getTelemetry();
    const hold = this.purseSeineSystem.getHoldState();

    return {
      schemaVersion: 1,
      savedAt: nowIso,
      money: econ.moneyVnd,
      fuel: econ.fuelLiters,
      ice: econ.iceKg,
      hullIntegrity: econ.hullPct,
      shipTier: this.upgradeSystem.getShipTier(),
      upgrades: this.upgradeSystem.getLevels(),
      cargo: {
        bySpeciesKg: { ...hold.bySpeciesKg },
        goldenBySpeciesKg: { ...hold.goldenBySpeciesKg },
        freshnessPct: econ.freshnessPct,
      },
      market: {
        ca_com: { ...econ.marketQuotes.ca_com },
        ca_nuc: { ...econ.marketQuotes.ca_nuc },
        ca_trich: { ...econ.marketQuotes.ca_trich },
        ca_ngu: { ...econ.marketQuotes.ca_ngu },
      },
      world: {
        timeOfDay: this.timeOfDay,
        boatX: this.boatController.state.x,
        boatZ: this.boatController.state.z,
        boatYaw: this.boatController.state.yaw,
        weather: this.weatherSystem.getTargetState(),
      },
      stats: { ...this.stats },
      almanac: this.progressionSystem.getAlmanacSnapshot(),
      dailyOrders: this.progressionSystem.getDailyOrdersSnapshot(),
    };
  }

  public saveProgressNow(manual = false): boolean {
    if (this.disposed) return false;
    const nowIso = new Date().toISOString();

    if (this.storageMode === 'cloud') {
      // Never push to Cloud before the initial Server save has been loaded
      if (!this.cloudSaveReady) return false;
      const dto = this.getCurrentSaveSnapshot(nowIso);
      this.saveSeq += 1;
      this.savedAtIso = nowIso;
      this.autoSaveTimer = 0;
      if (manual) {
        this.economySystem.notifyRescueDispatch('☁️ Đang đồng bộ tiến độ lên máy chủ Cloud...');
      }
      this.onSaveData?.(dto, manual);
      this.telemetryDirty = true;
      return true;
    }

    // Offline mode: strictly persist only to Offline localStorage key
    const dto = this.getCurrentSaveSnapshot(nowIso);
    const ok = writePlayerSave(dto);
    if (ok) {
      this.saveSeq += 1;
      this.savedAtIso = nowIso;
      this.autoSaveTimer = 0;
      if (manual) {
        this.economySystem.notifyRescueDispatch('💾 Đã lưu tiến độ Offline thành công!');
      }
      this.telemetryDirty = true;
    }
    return ok;
  }

  public purchaseUpgrade(id: UpgradeCategoryId): void {
    if (this.disposed || !this.isDocked) return;
    const cost = this.upgradeSystem.getNextUpgradeCost(id);
    if (cost === null) return;
    const nextLevel = this.upgradeSystem.getLevel(id) + 1;
    const maxLevel = this.upgradeSystem.getMaxLevel(id);
    const name = this.upgradeSystem.getCategoryDisplayName(id);
    if (!this.economySystem.spendForUpgrade(cost, name, nextLevel, maxLevel)) return;

    this.upgradeSystem.applyUpgradeLevelUp(id);
    this.applyAllUpgrades();
    this.audioSystem.playPortAction('upgrade');
    this.saveProgressNow(false);
    this.telemetryDirty = true;
  }

  /** Commissions the Tier 2 Offshore Steel Trawler ("Tàu Vỏ Thép Quỳnh Lập") in Offline mode. */
  public purchaseSteelShip(): void {
    if (this.disposed || !this.isDocked) return;
    const status = this.upgradeSystem.getSteelShipStatus();
    if (status.isOwned || !status.isEligible) return;
    if (!this.economySystem.spendForSteelShip(status.costVnd)) return;

    this.upgradeSystem.upgradeToSteelShip();
    this.applyAllUpgrades();
    this.audioSystem.playPortAction('upgrade');
    this.triggerCameraShake(0.35, 0.14);
    this.saveProgressNow(false);
    this.telemetryDirty = true;
  }

  /**
   * Resets progress to clean Level-1 starter state (3,000,000 VND).
   * - In Offline mode: clears Offline localStorage and returns null.
   * - In Cloud mode: leaves Offline localStorage untouched and returns the fresh DTO for immediate PUT /api/player/save.
   */
  public resetGameProgress(): PlayerSaveData | null {
    if (this.disposed) return null;
    if (this.storageMode === 'offline') {
      clearPlayerSave();
      this.resetSystemsToStarterState();
      return null;
    }

    this.resetSystemsToStarterState();
    const nowIso = new Date().toISOString();
    const freshDto = this.getCurrentSaveSnapshot(nowIso);
    this.saveSeq += 1;
    this.savedAtIso = nowIso;
    this.telemetryDirty = true;
    return freshDto;
  }

  public sellFishSpecies(speciesId: FishSpeciesId): void {
    if (this.disposed || !this.isDocked) return;
    const freshnessBefore = this.economySystem.getTelemetry().freshnessPct;
    const { soldKg, goldenKg } = this.purseSeineSystem.removeSpeciesFromHold(speciesId);
    if (soldKg > 0) {
      const remainingKg = this.purseSeineSystem.getHoldState().usedKg;
      const settlement = this.economySystem.creditFishSale(
        speciesId,
        soldKg,
        remainingKg,
        goldenKg,
      );
      this.stats.totalMoneyEarnedVnd += settlement.netRevenueVnd;
      this.audioSystem.playPortAction('sell');

      const soldMap: Record<FishSpeciesId, number> = {
        ca_com: 0,
        ca_nuc: 0,
        ca_trich: 0,
        ca_ngu: 0,
      };
      soldMap[speciesId] = soldKg;
      const summary = this.progressionSystem.recordFishSale(
        soldMap,
        settlement.grossRevenueVnd,
        freshnessBefore,
        remainingKg,
        false,
        settlement.maintenanceFeeVnd,
        settlement.maintenanceFeeRate,
        settlement.marketDeltaVnd,
        settlement.goldenBonusVnd,
      );
      if (summary) {
        this.onTripSummary?.(summary);
      }

      this.saveProgressNow(false);
      this.telemetryDirty = true;
    }
  }

  public sellAllFish(): void {
    if (this.disposed || !this.isDocked) return;
    const hold = this.purseSeineSystem.getHoldState();
    if (hold.usedKg <= 0) return;
    const freshnessBefore = this.economySystem.getTelemetry().freshnessPct;
    const { bySpeciesKg: soldBySpecies, goldenBySpeciesKg } = this.purseSeineSystem.clearHold();
    const settlement = this.economySystem.creditSellAllFish(soldBySpecies, goldenBySpeciesKg);
    this.stats.totalMoneyEarnedVnd += settlement.netRevenueVnd;
    this.audioSystem.playPortAction('sell');

    const summary = this.progressionSystem.recordFishSale(
      soldBySpecies,
      settlement.grossRevenueVnd,
      freshnessBefore,
      0,
      true,
      settlement.maintenanceFeeVnd,
      settlement.maintenanceFeeRate,
      settlement.marketDeltaVnd,
      settlement.goldenBonusVnd,
    );
    if (summary) {
      this.onTripSummary?.(summary);
    }

    this.saveProgressNow(false);
    this.telemetryDirty = true;
  }

  /** Records an authoritative Online market sale into Daily Orders & Trip Summary modal. */
  public recordOnlineSale(
    soldBySpecies: Record<FishSpeciesId, number>,
    grossRevenueVnd: number,
    freshnessBeforePct: number,
    remainingHoldKg: number,
    isSellAll: boolean,
    maintenanceFeeVnd = 0,
    maintenanceFeeRate = 0,
    marketDeltaVnd = 0,
    goldenBonusVnd = 0,
  ): void {
    if (this.disposed) return;
    const summary = this.progressionSystem.recordFishSale(
      soldBySpecies,
      grossRevenueVnd,
      freshnessBeforePct,
      remainingHoldKg,
      isSellAll,
      maintenanceFeeVnd,
      maintenanceFeeRate,
      marketDeltaVnd,
      goldenBonusVnd,
    );
    if (summary) {
      this.onTripSummary?.(summary);
    }
    this.telemetryDirty = true;
  }

  /** Records supply cost spent via Online refill endpoint into the active trip ledger. */
  public recordOnlineSupplyCost(costVnd: number): void {
    if (this.disposed) return;
    this.progressionSystem.recordSupplyCost(costVnd);
  }

  /** Claims a completed Daily Order reward in Offline mode. */
  public claimDailyOrderOffline(orderId: string): boolean {
    if (this.disposed) return false;
    const res = this.progressionSystem.claimDailyOrderLocal(orderId);
    if (!res.ok) return false;
    this.economySystem.creditBonusReward(res.rewardVnd, res.title);
    this.stats.totalMoneyEarnedVnd += res.rewardVnd;
    this.audioSystem.playPortAction('upgrade');
    this.saveProgressNow(false);
    this.telemetryDirty = true;
    return true;
  }

  /** Quick CTA from Trip Summary Modal (Offline): tops up diesel if needed and sails out immediately. */
  public quickRefuelAndUndockOffline(): void {
    if (this.disposed) return;
    if (this.isDocked) {
      if (!this.economySystem.buyFuel('full')) {
        this.economySystem.buyFuel(50);
      }
      const spent = this.economySystem.getLastSupplySpendCostVnd();
      if (spent > 0) {
        this.progressionSystem.recordSupplyCost(spent);
        this.boatController.setFuelDisabled(false);
        this.audioSystem.playPortAction('fuel');
      }
      this.toggleDock();
    }
  }

  public buyFuel(amount: number | 'full'): void {
    if (this.disposed || !this.isDocked) return;
    if (this.economySystem.buyFuel(amount)) {
      this.progressionSystem.recordSupplyCost(this.economySystem.getLastSupplySpendCostVnd());
      this.boatController.setFuelDisabled(false);
      this.audioSystem.playPortAction('fuel');
      this.saveProgressNow(false);
      this.telemetryDirty = true;
    }
  }

  public buyIce(amount: number | 'full'): void {
    if (this.disposed || !this.isDocked) return;
    if (this.economySystem.buyIce(amount)) {
      this.progressionSystem.recordSupplyCost(this.economySystem.getLastSupplySpendCostVnd());
      this.audioSystem.playPortAction('ice');
      this.saveProgressNow(false);
      this.telemetryDirty = true;
    }
  }

  public repairHullFull(): void {
    if (this.disposed || !this.isDocked) return;
    if (this.economySystem.repairHullFull()) {
      this.progressionSystem.recordSupplyCost(this.economySystem.getLastSupplySpendCostVnd());
      this.boatController.setSpeedLimitMultiplier(1.0);
      this.audioSystem.playPortAction('repair');
      this.saveProgressNow(false);
      this.telemetryDirty = true;
    }
  }

  public requestSeaRefuelRescue(): void {
    if (this.disposed || this.isDocked || this.rescueSystem.isActive()) return;
    const econ = this.economySystem.getTelemetry();
    if (econ.hullPct <= 0) return;
    this.cancelLocalSos(false);
    this.purseSeineSystem.cancelDeployment();
    this.boatController.setNeutral();
    if (this.rescueSystem.startRefuelAtSea(this.playerTowTarget)) {
      this.audioSystem.playVhfSquelch();
      this.economySystem.notifyRescueDispatch(
        '📻 VHF Kênh 16: Đã điều tàu tiếp dầu SAR-37 chạy ra vị trí của bạn!',
      );
      this.telemetryDirty = true;
    }
  }

  public requestTowToPortRescue(): void {
    if (this.disposed || this.isDocked || this.rescueSystem.isActive()) return;
    this.cancelLocalSos(false);
    this.purseSeineSystem.cancelDeployment();
    this.fishingLightSystem.setEnabled(false);
    this.boatController.setControlsLocked(true);
    if (this.rescueSystem.startTowToPort(this.playerTowTarget, false)) {
      this.audioSystem.playVhfSquelch();
      this.economySystem.notifyRescueDispatch(
        '📻 VHF Kênh 16: Tàu lai dắt SAR-37 đang chạy ra móc cáp kéo bạn về Cảng cá Quỳnh Lập!',
      );
      this.telemetryDirty = true;
    }
  }

  public fastForwardRescueTow(): void {
    if (this.disposed) return;
    if (this.rescueSystem.fastForwardTow()) {
      const bx = this.boatController.state.x;
      const bz = this.boatController.state.z;
      this.prevBoatX = bx;
      this.prevBoatZ = bz;
      this.chaseHeading = this.boatController.state.yaw;
      this.chaseYawOffset = 0;
      this.telemetryDirty = true;
    }
  }

  public addDebugMoney(): void {
    if (this.disposed) return;
    this.economySystem.addTestMoney(5_000_000);
    this.telemetryDirty = true;
  }

  public drainDebugFuel(): void {
    if (this.disposed) return;
    this.economySystem.drainFuelForTest();
    this.boatController.setFuelDisabled(true);
    this.fishingLightSystem.setEnabled(false);
    this.telemetryDirty = true;
  }

  public triggerPurseSeineAction(): void {
    if (this.disposed) return;
    const action = this.purseSeineSystem.triggerAction(this.fishingLightSystem.power);
    if (action === 'deployed') {
      this.audioSystem.playNetSplash('deploy');
      this.onLocalImmediateSync?.();
    } else if (action === 'closed') {
      this.audioSystem.playNetSplash('close');
      this.onLocalImmediateSync?.();
    }
  }

  public cancelPurseSeine(): void {
    if (this.disposed) return;
    this.purseSeineSystem.cancelDeployment();
    this.onLocalImmediateSync?.();
  }

  public toggleDock(): void {
    if (this.disposed) return;
    if (this.rescueSystem.isControllingPlayer()) return;
    if (this.isDocked) {
      this.isDocked = false;
      this.boatCollisionGraceTimer = 5.0;
      this.boatController.setControlsLocked(false);
      if (this.purseSeineSystem.getHoldState().usedKg === 0) {
        this.fishSystem.ensureStarterSchoolNearChannel();
      }
      this.saveProgressNow(false);
      this.telemetryDirty = true;
      return;
    }

    const bx = this.boatController.state.x;
    const bz = this.boatController.state.z;
    const inZone = this.portSystem.isPointInDockingZone(bx, bz);
    const slowEnough =
      Math.abs(this.boatController.getSpeedKnots()) < PORT_DOCKING_ZONE.maxDockSpeedKnots;

    if (inZone && slowEnough) {
      this.cancelLocalSos(false);
      this.isDocked = true;
      this.boatController.setControlsLocked(true);
      this.saveProgressNow(false);
      this.telemetryDirty = true;
    }
  }

  private applySkyTime(hours: number): void {
    this.skySystem.setTimeOfDay(hours);
    const nightBoost = this.skySystem.lightingState.nightFactor;
    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(0.68, 1.04, nightBoost);
  }

  public setWaveIntensity(intensity: number): void {
    if (this.disposed) return;
    this.manualWaveOverride = THREE.MathUtils.clamp(intensity, 0.2, 2.0);
    this.waveIntensity = this.manualWaveOverride;
    this.oceanSystem.setWaveIntensity(this.waveIntensity);
  }

  public setWeather(state: WeatherStateId): void {
    if (this.disposed) return;
    this.manualWaveOverride = null;
    this.weatherSystem.setWeather(state, false);
    this.telemetryDirty = true;
  }

  public triggerDebugLightning(): void {
    if (this.disposed) return;
    this.audioSystem.unlockFromUserGesture();
    this.weatherSystem.triggerImmediateCloseStrike(this.camera);
  }

  public setShowBuoyancyDebug(visible: boolean): void {
    if (this.disposed) return;
    this.buoyancySystem.setShowDebugProbes(visible);
    this.collisionSystem.setShowDebug(visible);
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    if (this.disposed) return;
    this.graphicsQuality = quality;
    this.handleResize();
  }

  private getEffectivePixelRatio(): number {
    const cap = this.graphicsQuality === 'high' ? 1.5 : 1.0;
    return Math.min(window.devicePixelRatio || 1, cap);
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    const pixelRatio = this.getEffectivePixelRatio();

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height);
    this.skySystem.onResize(pixelRatio);
    this.wakeSystem.onResize(pixelRatio);
    this.fishSystem.onResize(pixelRatio);
    this.purseSeineSystem.onResize(pixelRatio);
  }

  private triggerCameraShake(durationSec: number, strength: number): void {
    this.cameraShakeDuration = Math.max(0.1, durationSec);
    this.cameraShakeTimer = Math.max(this.cameraShakeTimer, this.cameraShakeDuration);
    this.cameraShakeStrength = Math.max(this.cameraShakeStrength, strength);
  }

  private updateCamera(dt: number): void {
    const bx = this.boatController.state.x;
    const by = this.buoyancySystem.state.y;
    const bz = this.boatController.state.z;
    const boatYaw = this.boatController.state.yaw;

    const deltaX = bx - this.prevBoatX;
    const deltaZ = bz - this.prevBoatZ;
    this.prevBoatX = bx;
    this.prevBoatZ = bz;

    if (this.cameraMode === 'chase') {
      // Smoothly follow boat heading with gentle turn lag so the hull visibly carves turns
      const headingDiff = wrapAngleRad(boatYaw - this.chaseHeading);
      this.chaseHeading = wrapAngleRad(
        this.chaseHeading + headingDiff * (1 - Math.exp(-2.6 * dt)),
      );

      // After 3.6s without dragging, gently recenter viewing angle behind stern
      if (!this.chaseDragging) {
        this.chaseIdleSeconds += dt;
        if (this.chaseIdleSeconds > 3.6 && Math.abs(this.chaseYawOffset) > 0.002) {
          this.chaseYawOffset *= Math.exp(-0.85 * dt);
        }
      }

      const camAngle = this.chaseHeading + this.chaseYawOffset;
      const horizDist = Math.cos(this.chasePitch) * this.chaseDistance;
      const vertHeight = Math.sin(this.chasePitch) * this.chaseDistance;

      // Subtle forward look-ahead along bow so you see incoming waves & buoys clearly
      const forwardX = -Math.sin(boatYaw);
      const forwardZ = -Math.cos(boatYaw);
      this.chaseLookTarget.set(bx + forwardX * 2.5, by + 2.1, bz + forwardZ * 2.5);

      this.chaseDesiredPos.set(
        bx + Math.sin(camAngle) * horizDist,
        by + 2.2 + vertHeight,
        bz + Math.cos(camAngle) * horizDist,
      );

      const posLerp = 1 - Math.exp(-7.5 * dt);
      this.camera.position.lerp(this.chaseDesiredPos, posLerp);

      // Keep camera safely above the live ocean surface
      const camWave = getWaveHeightAndNormal(
        this.camera.position.x,
        this.camera.position.z,
        this.elapsedSeconds,
        this.waveIntensity,
      );
      const minCamY = camWave.height + 1.6;
      if (this.camera.position.y < minCamY) {
        this.camera.position.y = minCamY;
      }

      this.camera.lookAt(this.chaseLookTarget);
    } else {
      // Free OrbitControls smoothly rides along with the moving boat
      this.controls.target.x += deltaX;
      this.controls.target.z += deltaZ;
      this.controls.target.y += (by + 1.8 - this.controls.target.y) * (1 - Math.exp(-5.0 * dt));
      this.camera.position.x += deltaX;
      this.camera.position.z += deltaZ;

      this.controls.update();

      const camWave = getWaveHeightAndNormal(
        this.camera.position.x,
        this.camera.position.z,
        this.elapsedSeconds,
        this.waveIntensity,
      );
      const minCamY = camWave.height + 1.5;
      if (this.camera.position.y < minCamY) {
        this.camera.position.y = minCamY;
      }
    }

    // Subtle shockwave camera shake (close thunder or juicy purse-seine haul catch!)
    if (this.cameraShakeTimer > 0) {
      this.cameraShakeTimer = Math.max(0, this.cameraShakeTimer - dt);
      const norm = this.cameraShakeTimer / Math.max(0.1, this.cameraShakeDuration);
      const amp = this.cameraShakeStrength * norm * norm;
      this.camera.position.x += Math.sin(this.elapsedSeconds * 58.0) * amp;
      this.camera.position.y += Math.cos(this.elapsedSeconds * 71.0) * amp * 0.72;
      this.camera.position.z += Math.sin(this.elapsedSeconds * 47.0 + 1.3) * amp;
      if (this.cameraShakeTimer <= 0) {
        this.cameraShakeStrength = 0;
      }
    }
  }

  private readonly animate = (now: number): void => {
    if (this.disposed) return;

    this.rafId = requestAnimationFrame(this.animate);

    const rawDelta = (now - this.lastTimestamp) * 0.001;
    this.lastTimestamp = now;
    const dt = Math.min(Math.max(rawDelta, 0), 0.1);
    this.elapsedSeconds += dt;

    // 0. Automatic day/night time progression (local in Offline; Server-authoritative when Online)
    if (!this.timePaused && !this.multiplayerSyncActive) {
      this.timeOfDay = (this.timeOfDay + TIME_OF_DAY_HOURS_PER_SEC * dt) % 24;
      this.applySkyTime(this.timeOfDay);
    }

    // 0b. Periodic 30-second Auto-Save (only when ready and not mid-net or mid-rescue)
    if (this.storageMode === 'offline' || this.cloudSaveReady) {
      this.autoSaveTimer += dt;
      if (
        this.autoSaveTimer >= 30 &&
        !this.rescueSystem.isActive() &&
        !this.purseSeineSystem.isDeploying() &&
        !this.purseSeineSystem.isNetClosed()
      ) {
        this.saveProgressNow(false);
      }
    }

    // 0c. Dynamic Offshore Weather (slightly elevated wind/rain tension when far offshore > 280m or hold > 75%)
    const distPortNow = this.portSystem.getDistanceToDock(
      this.boatController.state.x,
      this.boatController.state.z,
    );
    const holdNow = this.purseSeineSystem.getHoldState();
    const holdRatioNow = holdNow.capacityKg > 0 ? holdNow.usedKg / holdNow.capacityKg : 0;
    const offshoreTension = THREE.MathUtils.clamp((distPortNow - 280) / 240, 0, 1);
    const fullHoldTension = THREE.MathUtils.clamp((holdRatioNow - 0.75) / 0.25, 0, 1);
    const weatherTension = this.isDocked ? 0 : Math.max(offshoreTension, fullHoldTension);
    const weatherStep = this.weatherSystem.update(
      dt,
      this.camera,
      this.skySystem.lightingState,
      weatherTension,
    );
    this.skySystem.setWeatherModifiers(
      weatherStep.overcast,
      weatherStep.fogMult,
      weatherStep.lightningFlash,
    );
    this.waveIntensity =
      this.manualWaveOverride !== null ? this.manualWaveOverride : weatherStep.waveIntensity;
    this.oceanSystem.setWaveIntensity(this.waveIntensity);

    // 1. Marine helm controller -> Rescue towing/approach -> Boat-vs-Boat & 2D collision solver -> pose
    if (this.boatCollisionGraceTimer > 0) {
      this.boatCollisionGraceTimer = Math.max(0, this.boatCollisionGraceTimer - dt);
    }
    const isControlledByRescue = this.rescueSystem.isControllingPlayer();
    if (this.isDocked || this.externalControlsLocked) {
      this.boatController.dampDockedDrift(dt);
    }
    this.boatController.setControlsLocked(
      this.isDocked || isControlledByRescue || this.externalControlsLocked,
    );

    let boatPose: BuoyancyHorizontalPose;
    let collision = {
      hadCollision: false,
      solidImpactSpeed: 0,
      tetheredImpactSpeed: 0,
      deltaX: 0,
      deltaZ: 0,
      deltaForwardSpeed: 0,
      deltaLateralSpeed: 0,
      deltaYawVel: 0,
      impactPitchVel: 0,
      impactRollVel: 0,
    };

    if (this.rescueSystem.getTelemetry().phase === 'TOWING') {
      // During active SAR-37 towing, cable physics guides boatPose cleanly over live waves
      this.rescueSystem.update(
        dt,
        this.elapsedSeconds,
        this.waveIntensity,
        this.skySystem.lightingState,
        this.playerTowTarget,
      );
      boatPose = {
        x: this.boatController.state.x,
        z: this.boatController.state.z,
        yaw: this.boatController.state.yaw,
        extraPitchTorque: 0,
        extraRollTorque: 0,
      };
    } else {
      const driftX = this.isDocked ? 0 : weatherStep.windDriftX;
      const driftZ = this.isDocked ? 0 : weatherStep.windDriftZ;
      this.boatController.update(dt, driftX, driftZ);
      // 2-point hull-vs-hull physical collision against online remote boats (disabled during 5s spawn/undock grace)
      if (
        !this.isDocked &&
        this.boatCollisionGraceTimer <= 0 &&
        this.remoteBoatsManager.getRemoteCount() > 0
      ) {
        const boatHit = this.remoteBoatsManager.resolveBoatCollision(this.boatController.state);
        if (boatHit.hadCollision) {
          this.boatController.applyRemoteBoatCollision(
            boatHit.deltaX,
            boatHit.deltaZ,
            boatHit.newForwardSpeed,
            boatHit.newLateralSpeed,
            boatHit.deltaYawVel,
          );
          this.buoyancySystem.applyImpactImpulse(boatHit.impactPitchVel, boatHit.impactRollVel);
          if (boatHit.relativeImpactSpeed >= 0.85) {
            this.audioSystem.playBoatToBoatImpact(boatHit.relativeImpactSpeed);
          }
        }
      }
      collision = this.collisionSystem.update(dt, this.boatController.state);
      boatPose = this.boatController.applyCollisionResponse(collision);
      if (collision.hadCollision) {
        this.buoyancySystem.applyImpactImpulse(
          collision.impactPitchVel,
          collision.impactRollVel,
        );
        if (collision.solidImpactSpeed > 0.35) {
          this.audioSystem.playSolidHullImpact(collision.solidImpactSpeed);
        }
        if (collision.tetheredImpactSpeed > 0.35) {
          this.audioSystem.playBuoyBump(collision.tetheredImpactSpeed);
        }
      }
    }

    // 1b. Economy & Survival Resources (Market prices, Diesel burn, Ice/Freshness, Hull damage)
    const holdState = this.purseSeineSystem.getHoldState();
    const econStep = this.economySystem.update({
      dt,
      timeOfDayHours: this.timeOfDay,
      timePaused: this.timePaused,
      isDocked: this.isDocked || this.externalControlsLocked,
      isBeingRescued: this.rescueSystem.isActive(),
      throttle: this.boatController.state.throttle,
      speedMs: this.boatController.state.forwardSpeed,
      waveIntensity: this.waveIntensity,
      fishingLightOn: this.fishingLightSystem.isOn,
      fishingLightPower: this.fishingLightSystem.power,
      holdUsedKg: holdState.usedKg,
      holdCapacityKg: holdState.capacityKg,
      solidImpactSpeed: collision.solidImpactSpeed,
    });

    this.boatController.setFuelDisabled(econStep.fuelOut);
    if (econStep.fuelOut && this.fishingLightSystem.isOn) {
      this.fishingLightSystem.setEnabled(false);
    }
    this.boatController.setSpeedLimitMultiplier(econStep.hullDamagedSlowdown ? 0.75 : 1.0);

    if (econStep.triggerHullFailureRescue && !this.rescueSystem.isActive()) {
      this.purseSeineSystem.cancelDeployment();
      this.fishingLightSystem.setEnabled(false);
      this.boatController.setControlsLocked(true);
      this.rescueSystem.startTowToPort(this.playerTowTarget, true);
      this.audioSystem.playVhfSquelch();
      this.economySystem.notifyRescueDispatch(
        '🆘 Thân tàu vỡ nghiêm trọng (0%)! Tự động phát tín hiệu VHF Kênh 16 — Tàu SAR-37 đang ra lai dắt!',
      );
      this.telemetryDirty = true;
    }

    // 2. Multi-point inertial buoyancy physics -> final boat world matrix & Hull Mask
    this.buoyancySystem.update(dt, this.elapsedSeconds, this.waveIntensity, boatPose);
    this.boatRig.root.updateMatrixWorld(true);
    this.boatInvMatrix.copy(this.boatRig.root.matrixWorld).invert();
    if (this.boatRig.getShipTier() === 2) {
      this.boatInvMatrix.premultiply(this.steelMaskScaleMatrix);
    }
    this.oceanSystem.setBoatHullMask(this.boatInvMatrix);

    // 2z. Local 3D Red SOS Parachute Flare hovering 18–25m above distressed local vessel
    if (this.localSosActive) {
      this.localSosElapsedSec += dt;
      this.localSosFlare.update(
        this.elapsedSeconds,
        boatPose.x,
        boatPose.z,
        this.buoyancySystem.state.y,
      );
    }

    // 2a. Update SAR-37 Rescue Vessel & 3D Catenary Tow Rope (0-frame lag after boat matrixWorld)
    if (this.rescueSystem.isActive()) {
      if (this.rescueSystem.getTelemetry().phase === 'TOWING') {
        this.rescueSystem.syncTowRopeVisual(this.elapsedSeconds, this.waveIntensity);
      } else {
        this.rescueSystem.update(
          dt,
          this.elapsedSeconds,
          this.waveIntensity,
          this.skySystem.lightingState,
          this.playerTowTarget,
        );
      }
    }

    // 2b. High-pressure night fishing lights + automatic cabin lighting -> sync to OceanSystem shader
    this.fishingLightSystem.update(dt, this.elapsedSeconds, this.timeOfDay);
    this.oceanSystem.setBoatFishingLight(
      this.fishingLightSystem.worldPosition,
      this.fishingLightSystem.power,
      this.fishingLightSystem.oceanRadius,
    );

    // 2c. Purse-Seine Net deployment, Floating Light Buoy, polygon capture & hydraulic winch hauling
    this.purseSeineSystem.update(
      dt,
      this.elapsedSeconds,
      this.waveIntensity,
      this.skySystem.lightingState,
    );

    // 2d. AI Fish Schools (Floating Light Buoy hold, gentle spook rules, 17:30-06:30 lights & haul boil)
    this.fishSystem.update({
      dt,
      elapsedSeconds: this.elapsedSeconds,
      timeOfDayHours: this.timeOfDay,
      waveIntensity: this.waveIntensity,
      boatX: boatPose.x,
      boatZ: boatPose.z,
      boatYaw: boatPose.yaw,
      boatSpeedKnots: this.boatController.getSpeedKnots(),
      boatThrottle: this.boatController.state.throttle,
      lightPos: this.fishingLightSystem.worldPosition,
      lightPower: this.fishingLightSystem.power,
      lightAttractionRadius: this.fishingLightSystem.effectiveRadius,
      lightGatherSpeedMult: this.activeLightGatherMult,
      sonarLevel: this.activeSonarLevel,
      lightBuoy: this.purseSeineSystem.getLightBuoyState(),
      isDeployingNet: this.purseSeineSystem.isDeploying(),
      haulRing: this.purseSeineSystem.getHaulRingState(),
      isRainOrStorm: weatherStep.isRainOrStorm,
      lighting: this.skySystem.lightingState,
    });

    // 3. Boat visual animations (flag, waterline contact foam) & dynamic shadow frustum tracking
    this.boatRig.update(dt, this.elapsedSeconds, this.skySystem.lightingState);
    this.skySystem.setShadowFocus(
      boatPose.x,
      this.buoyancySystem.state.y,
      boatPose.z,
    );

    // 4. Propeller Kelvin V-wake ribbon & bow sea spray particles (2 draw calls)
    this.wakeSystem.update(
      dt,
      this.elapsedSeconds,
      this.waveIntensity,
      this.boatRig,
      this.boatController.state.forwardSpeed,
      this.boatController.state.enginePower,
      boatPose.yaw,
      this.skySystem.lightingState,
    );

    // 4b. Update Port Lighthouse rotation, night pier lights & living harbor residents (< 280m mobile guard)
    this.portSystem.update(
      dt,
      this.elapsedSeconds,
      this.timeOfDay,
      this.waveIntensity,
      boatPose.x,
      boatPose.z,
    );
    this.portLifeSystem.update(
      dt,
      this.elapsedSeconds,
      this.timeOfDay,
      this.waveIntensity,
      boatPose.x,
      boatPose.z,
    );

    // 4c. Update Online Multiplayer Remote Vessels & Autonomous 8-Boat NPC Fishing Fleet
    this.remoteBoatsManager.update(
      dt,
      this.elapsedSeconds,
      this.waveIntensity,
      this.camera,
      this.skySystem.lightingState,
    );
    const liveWeatherTelemetry = this.weatherSystem.getTelemetry();
    const liveMarketQuotes = this.economySystem.getTelemetry().marketQuotes;
    this.npcFleetSystem.update({
      dt,
      elapsedSeconds: this.elapsedSeconds,
      timeOfDayHours: this.timeOfDay,
      waveIntensity: this.waveIntensity,
      camera: this.camera,
      lighting: this.skySystem.lightingState,
      playerX: boatPose.x,
      playerZ: boatPose.z,
      localBoatCode: this.currentBoatCode,
      localSosActive: this.localSosActive,
      localSosElapsedSec: this.localSosElapsedSec,
      weatherState: liveWeatherTelemetry.current,
      stormWarningSeconds: liveWeatherTelemetry.stormWarningSeconds,
      fishSystem: this.fishSystem,
      marketQuotes: liveMarketQuotes,
    });

    // 5. Update 5 physical channel buoys (live collider x/z + wave normal + knockback tilt)
    for (let i = 0; i < this.channelBuoys.entries.length; i++) {
      const b = this.channelBuoys.entries[i];
      const col = b.collider;
      const wave = getWaveHeightAndNormal(col.x, col.z, this.elapsedSeconds, this.waveIntensity);
      this.buoyHeights[i] = wave.height;

      b.group.position.set(col.x, wave.height, col.z);
      this.buoyNormal.set(wave.normalX, wave.normalY, wave.normalZ).normalize();
      this.buoyWaveQuat.setFromUnitVectors(WORLD_UP, this.buoyNormal);
      this.buoyImpactEuler.set(col.impactTiltX, 0, col.impactTiltZ);
      this.buoyImpactQuat.setFromEuler(this.buoyImpactEuler);
      b.group.quaternion.copy(this.buoyImpactQuat).multiply(this.buoyWaveQuat);
    }

    // Update optional collision wireframe rings when Debug checkbox is enabled
    this.collisionSystem.updateDebugVisuals(
      boatPose.x,
      this.buoyancySystem.state.y,
      boatPose.z,
      boatPose.yaw,
      this.buoyHeights,
    );

    // 6. Camera follow / free orbit update
    this.updateCamera(dt);

    // 7. Sky domes, lights, fog, and Ocean shader uniforms
    this.skySystem.update(this.elapsedSeconds, this.camera);
    this.oceanSystem.update(
      this.elapsedSeconds,
      this.camera,
      this.skySystem.lightingState,
    );

    // 7b. Update Continuous Maritime Audio Soundscape (Diesel, Swell, Wind, Rain, Winch, VHF, Sonar)
    const rescueTelemetry = this.rescueSystem.getTelemetry();
    if (rescueTelemetry.phase !== this.lastRescuePhase) {
      if (rescueTelemetry.phase !== 'IDLE') {
        this.audioSystem.playVhfSquelch();
      }
      this.lastRescuePhase = rescueTelemetry.phase;
    }
    const towNow = this.isLocalTowingActive();
    if (towNow !== this.lastSyncedTowingActive) {
      this.lastSyncedTowingActive = towNow;
      this.onLocalTowStateChange?.(towNow);
      this.onLocalImmediateSync?.();
    }
    const psAudio = this.purseSeineSystem.getTelemetry();
    const nearestSchoolForPing = this.sonarVisible
      ? this.fishSystem.getNearestSchoolInfo(boatPose.x, boatPose.z, 92, this.activeSonarLevel)
      : null;
    this.audioSystem.update({
      dt,
      throttle: this.boatController.state.throttle,
      enginePower: this.boatController.state.enginePower,
      speedMs: this.boatController.state.forwardSpeed,
      fuelOut: econStep.fuelOut,
      isDocked: this.isDocked,
      waveIntensity: this.waveIntensity,
      rainDensity: weatherStep.rainDensity,
      harborExposure: getHarborCalmFactor(boatPose.x, boatPose.z),
      purseSeinePhase: psAudio.phase,
      trappedKg: psAudio.trappedKg,
      sonarVisible: this.sonarVisible,
      nearestSchoolDist: nearestSchoolForPing ? nearestSchoolForPing.distance : null,
    });

    this.renderer.render(this.scene, this.camera);

    // 8. Throttled HUD telemetry (~10Hz, or immediate when a port commerce/rescue action fires)
    this.fpsFrameCount += 1;
    this.fpsAccumSeconds += rawDelta;
    if (this.fpsAccumSeconds >= 0.1 || this.telemetryDirty) {
      if (this.fpsAccumSeconds >= 0.1) {
        this.lastReportedFps = Math.round(this.fpsFrameCount / this.fpsAccumSeconds);
        this.lastReportedFrameMs = (this.fpsAccumSeconds / this.fpsFrameCount) * 1000;
        this.fpsFrameCount = 0;
        this.fpsAccumSeconds = 0;
      }
      this.telemetryDirty = false;

      for (let i = 0; i < this.channelBuoys.entries.length; i++) {
        const entry = this.channelBuoys.entries[i];
        this.sonarBuoyScratch[i].x = entry.collider.x;
        this.sonarBuoyScratch[i].z = entry.collider.z;
      }

      const sonarSnapshot = this.fishSystem.getSonarSnapshot(
        boatPose.x,
        boatPose.z,
        boatPose.yaw,
        this.sonarBuoyScratch,
        this.fishingLightSystem.power,
        this.fishingLightSystem.effectiveRadius,
        this.purseSeineSystem.getNetWorldPoints(),
        this.purseSeineSystem.isNetClosed(),
        this.purseSeineSystem.canCloseNet(),
        this.purseSeineSystem.getLightBuoyState(),
        this.activeSonarRange,
        this.activeSonarLevel,
      );
      const onlineBlips = this.remoteBoatsManager.getSonarBlips(
        boatPose.x,
        boatPose.z,
        boatPose.yaw,
        this.activeSonarRange,
      );
      const npcBlips = this.npcFleetSystem.getSonarBlips(
        boatPose.x,
        boatPose.z,
        boatPose.yaw,
        this.activeSonarRange,
      );
      sonarSnapshot.remoteBoats = onlineBlips.concat(npcBlips);

      this.onMetrics?.({
        fps: this.lastReportedFps,
        frameTimeMs: this.lastReportedFrameMs,
        timeOfDay: this.timeOfDay,
        buoyancy: this.buoyancySystem.getTelemetry(),
        navigation: {
          speedKnots: this.boatController.getSpeedKnots(),
          speedMs: this.boatController.state.forwardSpeed,
          headingDeg: this.boatController.getHeadingDeg(),
          throttle: this.boatController.state.throttle,
          rudder: this.boatController.state.rudder,
          cameraMode: this.cameraMode,
        },
        fishingLight: this.fishingLightSystem.getTelemetry(),
        sonar: sonarSnapshot,
        purseSeine: this.purseSeineSystem.getTelemetry(),
        port: {
          portName: PORT_NAME,
          distanceMeters: this.portSystem.getDistanceToDock(boatPose.x, boatPose.z),
          bearingDeg: this.portSystem.getBearingToDockDeg(boatPose.x, boatPose.z),
          inDockingZone: this.portSystem.isPointInDockingZone(boatPose.x, boatPose.z),
          canDock:
            !this.rescueSystem.isActive() &&
            this.portSystem.isPointInDockingZone(boatPose.x, boatPose.z) &&
            Math.abs(this.boatController.getSpeedKnots()) < PORT_DOCKING_ZONE.maxDockSpeedKnots,
          isDocked: this.isDocked,
        },
        economy: this.economySystem.getTelemetry(),
        rescue: this.rescueSystem.getTelemetry(),
        weather: this.weatherSystem.getTelemetry(),
        upgrades: this.upgradeSystem.getCardSnapshots(),
        shipTier: this.upgradeSystem.getShipTier(),
        steelShip: this.upgradeSystem.getSteelShipStatus(),
        stats: { ...this.stats },
        saveStatus: {
          saveSeq: this.saveSeq,
          savedAtIso: this.savedAtIso,
        },
        nearbyTradeBoat:
          this.multiplayerSyncActive && !this.isDocked && !this.rescueSystem.isActive()
            ? this.remoteBoatsManager.findNearestTradeCandidate(boatPose.x, boatPose.z, 40)
            : null,
        localSos: (() => {
          const rescuerInfo = this.localSosActive
            ? this.npcFleetSystem.getActiveRescuerInfo(boatPose.x, boatPose.z)
            : null;
          return {
            active: this.localSosActive,
            reason: this.localSosReason,
            elapsedSeconds: this.localSosElapsedSec,
            npcRescuerName: rescuerInfo?.displayName ?? null,
            npcRescuerBoatCode: rescuerInfo?.boatCode ?? null,
            npcRescuerDistMeters: rescuerInfo ? Math.round(rescuerInfo.distanceMeters) : null,
          };
        })(),
        nearbySosTarget:
          this.multiplayerSyncActive && !this.isDocked && !this.rescueSystem.isActive()
            ? this.remoteBoatsManager.findNearestSosTarget(boatPose.x, boatPose.z, 45)
            : null,
        almanac: this.progressionSystem.getAlmanacSnapshot(),
        dailyOrders: this.progressionSystem.getDailyOrdersSnapshot(),
        npcBoatCount: this.npcFleetSystem.getNpcCount(),
        npcLeaderboard: this.npcFleetSystem.getLeaderboardEntries(),
      });
    }
  };

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.handleChasePointerDown);
    window.removeEventListener('pointermove', this.handleChasePointerMove);
    window.removeEventListener('pointerup', this.handleChasePointerUp);
    window.removeEventListener('pointercancel', this.handleChasePointerUp);
    dom.removeEventListener('wheel', this.handleChaseWheel);
    dom.removeEventListener('contextmenu', this.handleContextMenu);

    this.resizeObserver.disconnect();
    this.controls.dispose();

    this.boatController.dispose();
    this.buoyancySystem.dispose();
    this.portSystem.dispose();
    this.portLifeSystem.dispose();
    this.collisionSystem.dispose();
    this.fishingLightSystem.dispose();
    this.purseSeineSystem.dispose();
    this.rescueSystem.dispose();
    this.audioSystem.dispose();
    this.fishSystem.dispose();
    this.wakeSystem.dispose();
    this.localSosFlare.dispose();
    this.remoteBoatsManager.dispose();
    this.npcFleetSystem.dispose();
    this.channelBuoys.dispose();

    this.scene.remove(this.boatRig.root);
    this.boatRig.dispose();

    this.scene.remove(this.oceanSystem.mesh);
    this.oceanSystem.dispose();
    this.weatherSystem.dispose();
    this.skySystem.dispose();

    this.renderer.dispose();
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
