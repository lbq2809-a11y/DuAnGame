export interface GerstnerWaveConfig {
  /** Normalized 2D horizontal propagation direction (x, z) */
  directionX: number;
  directionZ: number;
  /** Wavelength in meters */
  wavelength: number;
  /** Steepness parameter (Q in [0, 1]), sum of steepnesses should remain <= ~0.85 to avoid loops */
  steepness: number;
  /** Base wave amplitude in meters at intensity = 1.0 */
  amplitude: number;
  /** Speed multiplier relative to deep-water dispersion sqrt(g * k) */
  speedScale: number;
}

export interface WaveSample {
  /** Surface elevation Y in meters */
  height: number;
  /** Horizontal Gerstner displacement X in meters */
  displacementX: number;
  /** Horizontal Gerstner displacement Z in meters */
  displacementZ: number;
  /** Unit surface normal vector */
  normalX: number;
  normalY: number;
  normalZ: number;
  /** Approximate crest foam/Jacobian intensity in [0, 1] */
  crestFactor: number;
}

export type GraphicsQuality = 'smooth' | 'high';

export interface EnvironmentState {
  /** Time of day in hours [0, 24) */
  timeOfDay: number;
  /** Whether automatic day/night progression is paused */
  timePaused: boolean;
  /** Wave strength multiplier in [0.2, 2.0] */
  waveIntensity: number;
  /** Pixel ratio preset for iGPU tuning ('smooth' = 1.0, 'high' = 1.5) */
  graphicsQuality: GraphicsQuality;
}

export interface BoatBuoyancyTelemetry {
  /** Vertical heave elevation relative to mean sea level (meters) */
  heave: number;
  /** Bow pitch angle in degrees (+ = bow up, - = bow down) */
  pitchDeg: number;
  /** Roll angle in degrees (+ = starboard up / leaning port, - = port up / leaning starboard) */
  rollDeg: number;
}

export type CameraMode = 'chase' | 'free';

export interface FishingLightTelemetry {
  /** Whether the high-pressure fishing lamps are commanded ON */
  isOn: boolean;
  /** Actual warmed-up illumination intensity in [0, 1] */
  power: number;
  /** Effective underwater fish-attraction radius in meters */
  effectiveRadius: number;
}

export interface BoatNavigationTelemetry {
  /** Forward speed in knots (1 m/s = 1.943844 knots; negative when astern) */
  speedKnots: number;
  /** Forward speed in m/s */
  speedMs: number;
  /** Compass heading in degrees [0, 360): 0 = North (-Z), 90 = East (+X), 180 = South (+Z), 270 = West (-X) */
  headingDeg: number;
  /** Marine throttle telegraph setting in [-0.4, 1.0] */
  throttle: number;
  /** Rudder deflection in [-1, 1] (-1 = port/left, +1 = starboard/right) */
  rudder: number;
  /** Active camera mode */
  cameraMode: CameraMode;
}

export type FishSpeciesId = 'ca_com' | 'ca_nuc' | 'ca_trich' | 'ca_ngu';

export type PurseSeinePhase = 'IDLE' | 'DEPLOYING' | 'CLOSING' | 'HAULING';

export interface FishHoldState {
  usedKg: number;
  capacityKg: number;
  bySpeciesKg: Record<FishSpeciesId, number>;
  /** Subset of bySpeciesKg caught from Golden Fish Schools (sells for 1.8x value) */
  goldenBySpeciesKg: Record<FishSpeciesId, number>;
}

export interface CatchRecordHighlight {
  speciesId: FishSpeciesId;
  speciesName: string;
  haulKg: number;
  specimenKg: number;
  isNewSpecies: boolean;
  isNewRecord: boolean;
}

export interface CatchSummaryEvent {
  id: number;
  totalKg: number;
  bySpeciesKg: Record<FishSpeciesId, number>;
  goldenKg?: number;
  wasEmpty: boolean;
  holdFullClipped: boolean;
  /** Newly unlocked Almanac species & broken personal records from this haul */
  highlights?: CatchRecordHighlight[];
}

export interface PurseSeineTelemetry {
  phase: PurseSeinePhase;
  deployedMeters: number;
  maxMeters: number;
  distanceToHeadBuoy: number;
  canClose: boolean;
  lowNetWarning: boolean;
  /** Haul / closing progress [0..1] */
  haulProgress: number;
  trappedKg: number;
  hold: FishHoldState;
  lastCatch: CatchSummaryEvent | null;
}

export interface SonarSchoolBlip {
  id: string;
  speciesId: FishSpeciesId;
  speciesName: string;
  /** Relative horizontal coordinates in Boat Heading-Up frame (+right, +forward) in meters */
  relRight: number;
  relForward: number;
  distance: number;
  radius: number;
  depth: number;
  count: number;
  /** Gathering progress under boat night lights [0..1] */
  attractionLevel: number;
  /** Echo intensity [0..1] combining density & shallowness (green -> yellow -> red-orange) */
  densityScore: number;
  spooked: boolean;
  /** True for the guaranteed near-channel starter school when fish hold is empty */
  isStarterTarget?: boolean;
  /** True for high-value pelagic species (Cá ngừ con, etc.) highlighted Gold/Orange at Sonar Lv 3+ */
  isHighValue?: boolean;
  /** True for deep offshore schools only detectable by Sonar Lv 5+ */
  isDeepOffshore?: boolean;
  /** True for timed Golden Fish School event (1.8x sale value & high trophy rate) */
  isGoldenSchool?: boolean;
}

export interface SonarBuoyBlip {
  relRight: number;
  relForward: number;
  isStarboardGreen: boolean;
}

export interface SonarNetPoint {
  relRight: number;
  relForward: number;
}

export interface SonarPortBlip {
  relRight: number;
  relForward: number;
  distance: number;
}

export interface SonarRemoteBoatBlip {
  playerId: number;
  boatCode: string;
  relRight: number;
  relForward: number;
  /** Relative heading angle in radians (0 = pointing straight up on Heading-Up Sonar) */
  relYaw: number;
  lightOn: boolean;
  /** True for autonomous AI NPC fishing vessels (rendered in distinct warm amber on Sonar) */
  isNpc?: boolean;
  /** True when this remote vessel is currently broadcasting an active SOS distress flare */
  sosActive?: boolean;
  sosReason?: string;
  /** True when this remote vessel is currently being towed back to port by SAR-37 */
  towingActive?: boolean;
  distanceMeters?: number;
}

export type MultiplayerConnectionStatus = 'offline' | 'connecting' | 'connected' | 'reconnecting';

export interface MultiplayerStatusTelemetry {
  status: MultiplayerConnectionStatus;
  onlineCount: number;
  remoteCount: number;
}

export interface MultiplayerDiagnostics {
  wsState: 'CLOSED' | 'CONNECTING' | 'OPEN' | 'RECONNECTING';
  txCount: number;
  rxCount: number;
  remoteBoats: number;
  lastSeq: number;
}

export interface PortTelemetry {
  portName: string;
  /** World distance from boat to docking zone center (meters) */
  distanceMeters: number;
  /** Compass bearing [0, 360) from boat to Port (0 = North -Z, 90 = East +X, 180 = South +Z) */
  bearingDeg: number;
  /** Whether the boat is inside the docking zone */
  inDockingZone: boolean;
  /** Whether speed < 2.5 knots inside the docking zone so [E] can dock */
  canDock: boolean;
  /** Whether the boat is currently docked and PortModal is open */
  isDocked: boolean;
}

export interface SonarGoldenBlip {
  relRight: number;
  relForward: number;
  distance: number;
  remainingSeconds: number;
  speciesName: string;
}

export interface SonarSnapshot {
  rangeMeters: number;
  schools: SonarSchoolBlip[];
  buoys: SonarBuoyBlip[];
  lightActive: boolean;
  lightRadius: number;
  /** Deployed purse-seine polyline in Heading-Up coordinates (index 0 = blinking head buoy) */
  netPoints: SonarNetPoint[];
  netClosed: boolean;
  netCanClose: boolean;
  /** Floating Light Buoy (Phao Đèn Giữ Cá) position in Heading-Up coordinates when active */
  lightBuoy: SonarNetPoint | null;
  /** Port docking anchor in Heading-Up coordinates (pinned to rim arrow if > range) */
  portBlip: SonarPortBlip;
  /** Active Golden Fish School event beacon (rim golden arrow shown from Sonar Lv 2+ if outside range) */
  goldenSchool: SonarGoldenBlip | null;
  /** Nearby online player vessels rendered as bright cyan directional triangles on Sonar */
  remoteBoats: SonarRemoteBoatBlip[];
  nearestSchool: {
    speciesName: string;
    distance: number;
    depth: number;
    attractionLevel: number;
    count: number;
    spooked: boolean;
    isHighValue?: boolean;
    isDeepOffshore?: boolean;
    isGoldenSchool?: boolean;
  } | null;
  engineWarning: boolean;
  /** Current Radar Sonar upgrade tier (1..5) */
  sonarLevel: UpgradeLevel;
  /** True from Sonar Lv 3+: high-value fish blips render in distinct gold/orange */
  highValueHighlightUnlocked: boolean;
  /** True at Sonar Lv 5: reveals deep offshore pelagic schools */
  deepOffshoreDetectUnlocked: boolean;
}

export type MarketEventPhase = 'NORMAL' | 'ANNOUNCED' | 'SURGE';

export interface MarketEventTelemetry {
  phase: MarketEventPhase;
  surgeSpeciesId: FishSpeciesId | null;
  surgeSpeciesName: string;
  surgeBonusPct: number;
  glutSpeciesId: FishSpeciesId | null;
  glutSpeciesName: string;
  glutDiscountPct: number;
  remainingSeconds: number;
  eventSeq: number;
}

export type PriceTrend = 'high' | 'stable' | 'low';

export interface SpeciesMarketQuote {
  speciesId: FishSpeciesId;
  basePriceVnd: number;
  currentPriceVnd: number;
  multiplier: number;
  trend: PriceTrend;
}

export interface GameAlertEvent {
  id: number;
  severity: 'info' | 'warning' | 'danger' | 'success';
  message: string;
}

export interface EconomyTelemetry {
  moneyVnd: number;
  fuelLiters: number;
  maxFuelLiters: number;
  fuelOut: boolean;
  iceKg: number;
  maxIceKg: number;
  /** Fish hold freshness [0..100] (100 when hold empty or freshly caught) */
  freshnessPct: number;
  /** Sell price multiplier derived from freshness (0.45..1.05) */
  freshnessPriceMultiplier: number;
  /** Vessel hull integrity [0..100] (%) */
  hullPct: number;
  /** Effective max hull durability points scaled by Reinforced Hull upgrade (100 -> 172) */
  hullMaxDurability: number;
  /** True when hullPct < 35% (limits max speed to 75%) */
  hullDamagedSlowdown: boolean;
  marketQuotes: Record<FishSpeciesId, SpeciesMarketQuote>;
  /** 2-Phase Dynamic Market Surge state (60s pre-announce -> 3m active surge) */
  marketEvent: MarketEventTelemetry;
  fuelPricePerLiter: number;
  icePricePerKg: number;
  repairPricePerPct: number;
  /** Anti-inflation hull repair multiplier: 1 + (averageShipLevel - 1) * 0.15 */
  repairCostMultiplier: number;
  /** Anti-inflation port & engine maintenance fee rate on fish sales (0 at Lv1 starter, 0.04 when total 5 core levels > 5) */
  portMaintenanceFeeRate: number;
  /** Sum of 5 core upgrade levels (engine + hold + sonar + hull + net), range 5..25 */
  totalCoreUpgradeLevel: number;
  /** Average core ship level across 5 core categories (1.0..5.0) */
  averageShipLevel: number;
  rescueFeeVnd: number;
  lastAlert: GameAlertEvent | null;
}

export type RescueMode = 'NONE' | 'REFUEL_AT_SEA' | 'TOW_TO_PORT';

export type RescuePhase =
  | 'IDLE'
  | 'APPROACHING'
  | 'REFUELING'
  | 'HOOKING'
  | 'TOWING'
  | 'DEPARTING';

export interface RescueTelemetry {
  active: boolean;
  mode: RescueMode;
  phase: RescuePhase;
  /** Distance from SAR-37 to player (APPROACHING) or player to Port (TOWING) in meters */
  distanceMeters: number;
  /** Progress [0..1] during REFUELING or HOOKING */
  actionProgress: number;
  /** Elapsed towing seconds (Fast-Forward button unlocks after 6s) */
  towElapsedSeconds: number;
  canFastForward: boolean;
  statusMessage: string;
  refuelFeeVnd: number;
  towFeeVnd: number;
}

export type ShipTier = 1 | 2;
export type CoreUpgradeCategoryId = 'engine' | 'hold' | 'sonar' | 'hull' | 'net';
export type UpgradeCategoryId = 'engine' | 'hold' | 'sonar' | 'hull' | 'net' | 'lights' | 'sonarFuel';
export type UpgradeLevel = 1 | 2 | 3 | 4 | 5;

export interface SteelShipStatus {
  shipTier: ShipTier;
  costVnd: number;
  qualifiedCoreCount: number;
  requiredCoreCount: number;
  requiredMinLevel: number;
  isEligible: boolean;
  isOwned: boolean;
}

export interface UpgradeLevels {
  engine: UpgradeLevel;
  hold: UpgradeLevel;
  sonar: UpgradeLevel;
  hull: UpgradeLevel;
  net: UpgradeLevel;
  /** Auxiliary & backward-compatible fields */
  lights: UpgradeLevel;
  sonarFuel: UpgradeLevel;
}

export interface UpgradeMilestoneHint {
  level: number;
  text: string;
  unlocked: boolean;
}

export interface UpgradeCardSnapshot {
  id: UpgradeCategoryId;
  name: string;
  icon: string;
  subtitle: string;
  isCore: boolean;
  level: UpgradeLevel;
  maxLevel: 4 | 5;
  isMaxed: boolean;
  nextCostVnd: number | null;
  currentStatsText: string;
  nextStatsText: string | null;
  milestoneHints: UpgradeMilestoneHint[];
}

export interface PlayerCareerStats {
  totalFishCaughtKg: number;
  totalMoneyEarnedVnd: number;
  totalHauls: number;
}

export interface SaveStatusTelemetry {
  /** Monotonic counter incremented each time a save succeeds (triggers 2s "Đã lưu ✓" badge) */
  saveSeq: number;
  savedAtIso: string | null;
}

export type WeatherStateId = 'CALM' | 'BREEZY' | 'RAIN' | 'STORM';

export type TouchControlMode = 'auto' | 'on' | 'off';

export interface AudioSettings {
  muted: boolean;
  /** Master volume [0..1] */
  masterVolume: number;
  /** Diesel engine, winch, waves, wind & rain volume [0..1] */
  engineAmbientVolume: number;
  /** Horn, thunder, collisions, VHF, sonar & port UI SFX volume [0..1] */
  sfxVolume: number;
  /** VHF WebRTC Voice Chat speaker volume [0..1] */
  voiceVolume: number;
  /** Mute incoming VHF voice speaker independently */
  voiceSpeakerMuted: boolean;
  /** false = Push-to-Talk [V] (default); true = open mic continuous mode */
  voiceContinuousMode: boolean;
}

export interface NearbyTradeCandidate {
  playerId: number;
  boatCode: string;
  displayName: string;
  distanceMeters: number;
}

export interface NearbySosTarget {
  playerId: number;
  boatCode: string;
  displayName: string;
  reason: string;
  distanceMeters: number;
}

export interface LocalSosTelemetry {
  active: boolean;
  reason: string;
  elapsedSeconds: number;
  npcRescuerName: string | null;
  npcRescuerBoatCode: string | null;
  npcRescuerDistMeters: number | null;
}

export interface VoiceSpeakerInfo {
  playerId: number;
  boatCode: string;
  displayName: string;
}

export interface TradeOfferPayload {
  money: number;
  fuel: number;
  ice: number;
  cargo: Record<FishSpeciesId, number>;
}

export interface TradeLimitsPayload {
  money: number;
  fuel: number;
  maxFuel: number;
  ice: number;
  maxIce: number;
  usedCargoKg: number;
  maxCargoKg: number;
  cargo: Record<FishSpeciesId, number>;
}

export interface TradeInviteEvent {
  tradeId: string;
  fromPlayerId: number;
  boatCode: string;
  displayName: string;
}

export interface TradeSessionState {
  tradeId: string;
  playerAId: number;
  boatCodeA: string;
  displayNameA: string;
  playerBId: number;
  boatCodeB: string;
  displayNameB: string;
  readyA: boolean;
  readyB: boolean;
  committing: boolean;
  offerA: TradeOfferPayload;
  offerB: TradeOfferPayload;
  limitsA: TradeLimitsPayload;
  limitsB: TradeLimitsPayload;
}

export interface VhfChatMessage {
  id: string;
  playerId: number;
  displayName: string;
  boatCode: string;
  text: string;
  timestamp: number;
  system: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  playerId: number;
  displayName: string;
  boatCode: string;
  money: number;
  totalFishCaughtKg: number;
  /** 1 = Wooden boat, 2 = Tier 2 Offshore Steel Trawler ("⭐ Vỏ Thép") */
  shipTier?: ShipTier;
  /** True for local Nghệ An NPC captains merged client-side */
  isNpc?: boolean;
  /** True when a real player is currently online in the sea room */
  isOnline?: boolean;
}

export interface LeaderboardResponse {
  by: 'money' | 'catch';
  top: LeaderboardEntry[];
  me: LeaderboardEntry | null;
}

export interface WeatherTelemetry {
  current: WeatherStateId;
  target: WeatherStateId;
  label: string;
  waveIntensity: number;
  overcast: number;
  rainDensity: number;
  /** Countdown seconds before an incoming STORM hits (0 when no storm forecast active) */
  stormWarningSeconds: number;
}

export interface FishAlmanacEntry {
  speciesId: FishSpeciesId;
  discovered: boolean;
  totalCaughtKg: number;
  bestHaulKg: number;
  /** Heaviest individual fish specimen caught (kg) */
  recordSpecimenKg: number;
}

export type FishAlmanacData = Record<FishSpeciesId, FishAlmanacEntry>;

export type DailyOrderKind = 'deliver_species' | 'fresh_delivery' | 'total_sell_kg';

export interface DailyOrderItem {
  id: string;
  kind: DailyOrderKind;
  title: string;
  description: string;
  speciesId?: FishSpeciesId;
  minFreshnessPct?: number;
  target: number;
  progress: number;
  rewardVnd: number;
  completed: boolean;
  claimed: boolean;
}

export interface DailyOrdersState {
  /** Calendar date key YYYY-MM-DD */
  dateKey: string;
  orders: DailyOrderItem[];
}

export interface TripSummaryData {
  id: number;
  totalSoldKg: number;
  avgFreshnessPct: number;
  grossRevenueVnd: number;
  /** Difference versus baseline freshness-adjusted price caused by dynamic market surge/glut (+ or -) */
  marketDeltaVnd: number;
  /** Extra bonus revenue earned from Golden Fish School catches (+0.8x on top of market price = 1.8x total) */
  goldenBonusVnd: number;
  /** Anti-inflation port & engine maintenance fee (0% for Lv1 starter, 4% when total 5 core upgrade levels > 5) */
  portMaintenanceFeeVnd: number;
  portMaintenanceFeeRate: number;
  supplyCostVnd: number;
  netProfitVnd: number;
  bySpeciesKg: Record<FishSpeciesId, number>;
  newSpeciesNames: string[];
  newRecordLabels: string[];
}

export interface EngineMetrics {
  fps: number;
  frameTimeMs: number;
  /** Live in-game clock hours [0, 24) */
  timeOfDay: number;
  buoyancy: BoatBuoyancyTelemetry;
  navigation: BoatNavigationTelemetry;
  fishingLight: FishingLightTelemetry;
  sonar: SonarSnapshot;
  purseSeine: PurseSeineTelemetry;
  port: PortTelemetry;
  economy: EconomyTelemetry;
  rescue: RescueTelemetry;
  weather: WeatherTelemetry;
  upgrades: UpgradeCardSnapshot[];
  /** Current vessel generation (1 = Wooden Boat, 2 = Steel Offshore Trawler) */
  shipTier: ShipTier;
  steelShip: SteelShipStatus;
  stats: PlayerCareerStats;
  saveStatus: SaveStatusTelemetry;
  /** Nearest online vessel within 40m eligible for Alongside Trade ([K]) */
  nearbyTradeBoat: NearbyTradeCandidate | null;
  /** Active local SOS distress beacon telemetry */
  localSos: LocalSosTelemetry;
  /** Nearest online vessel within 45m broadcasting SOS (eligible for +500,000đ rescue) */
  nearbySosTarget: NearbySosTarget | null;
  /** Fish Almanac (Sổ Tay Ngư Dân) progress & records */
  almanac: FishAlmanacData;
  /** Today's 2 Port Daily Orders */
  dailyOrders: DailyOrdersState;
  /** Number of active autonomous NPC vessels currently populating the sea */
  npcBoatCount: number;
  /** Live simulated leaderboard stats for all 8 Nghệ An NPC captains */
  npcLeaderboard: LeaderboardEntry[];
}
