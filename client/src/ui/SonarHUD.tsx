import { useEffect, useRef } from 'react';
import type { SonarSnapshot } from '../types/environment';

interface SonarHUDProps {
  sonar: SonarSnapshot;
  visible: boolean;
  compact?: boolean;
  onToggleVisible: () => void;
}

const RADAR_SIZE = 176;
const HALF = RADAR_SIZE / 2;
const INNER_RADIUS = HALF - 8;

function getEchoColor(
  densityScore: number,
  alpha: number,
  isHighValue: boolean,
  isDeepOffshore: boolean,
  highValueUnlocked: boolean,
): string {
  // Sonar Lv 3+: High-value fish (Cá ngừ con, deep pelagic schools) glow vivid Gold/Amber-Orange
  // strictly separated from emerald/teal regular small fish!
  if (highValueUnlocked && isHighValue) {
    if (isDeepOffshore || densityScore >= 0.72) {
      return `rgba(249, 115, 22, ${alpha})`; // Vivid amber-orange high-value / deep pelagic echo
    }
    return `rgba(250, 204, 21, ${alpha})`; // Bright gold high-value echo
  }
  if (highValueUnlocked) {
    // Small/common fish stay distinct cool emerald-teal green so gold/orange pops immediately
    if (densityScore >= 0.72) {
      return `rgba(45, 212, 191, ${alpha})`;
    }
    return `rgba(52, 211, 153, ${alpha})`;
  }
  // Sonar Lv 1-2: standard single-spectrum phosphor green/cyan echo (no value separation yet)
  if (densityScore >= 0.75) {
    return `rgba(74, 222, 128, ${alpha})`;
  }
  if (densityScore >= 0.48) {
    return `rgba(52, 211, 153, ${alpha})`;
  }
  return `rgba(45, 212, 191, ${alpha})`;
}

export function SonarHUD({ sonar, visible, compact = false, onToggleVisible }: SonarHUDProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sonarRef = useRef<SonarSnapshot>(sonar);
  sonarRef.current = sonar;

  // Lightweight ~18Hz canvas loop for smooth rotating radar sweep without React re-renders
  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastDraw = 0;
    const startTime = performance.now();

    const draw = (now: number) => {
      rafId = requestAnimationFrame(draw);
      if (now - lastDraw < 55) return; // ~18 Hz
      lastDraw = now;

      const data = sonarRef.current;
      const elapsedSec = (now - startTime) * 0.001;
      const range = Math.max(data.rangeMeters, 50);
      const scale = INNER_RADIUS / range;

      ctx.clearRect(0, 0, RADAR_SIZE, RADAR_SIZE);

      // 1. Circular marine phosphor dark background
      ctx.save();
      ctx.beginPath();
      ctx.arc(HALF, HALF, INNER_RADIUS, 0, Math.PI * 2);
      ctx.clip();

      const bgGrad = ctx.createRadialGradient(HALF, HALF, 6, HALF, HALF, INNER_RADIUS);
      bgGrad.addColorStop(0, '#06262b');
      bgGrad.addColorStop(0.75, '#03171d');
      bgGrad.addColorStop(1, '#020d14');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, RADAR_SIZE, RADAR_SIZE);

      // 2. Crosshair axes & 3 range rings (50m, 100m, 200m)
      ctx.strokeStyle = 'rgba(45, 212, 191, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(HALF, HALF - INNER_RADIUS);
      ctx.lineTo(HALF, HALF + INNER_RADIUS);
      ctx.moveTo(HALF - INNER_RADIUS, HALF);
      ctx.lineTo(HALF + INNER_RADIUS, HALF);
      ctx.stroke();

      const ringMeters = [
        Math.round(range * 0.25),
        Math.round(range * 0.5),
        Math.round(range),
      ];
      ctx.font = '8px ui-monospace, SFMono-Regular, monospace';
      ctx.fillStyle = 'rgba(94, 234, 212, 0.55)';
      ctx.textAlign = 'center';
      for (let ri = 0; ri < ringMeters.length; ri++) {
        const rm = ringMeters[ri];
        const isOuter = ri === ringMeters.length - 1;
        const rPx = rm * scale;
        ctx.strokeStyle = isOuter ? 'rgba(45, 212, 191, 0.35)' : 'rgba(45, 212, 191, 0.2)';
        ctx.beginPath();
        ctx.arc(HALF, HALF, rPx, 0, Math.PI * 2);
        ctx.stroke();
        if (!isOuter) {
          ctx.fillText(`${rm}m`, HALF + 12, HALF - rPx + 9);
        }
      }

      // 3. Dashed Fishing Light effective zone ring when lights are ON
      if (data.lightActive) {
        const lightPx = Math.min(INNER_RADIUS, data.lightRadius * scale);
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(HALF, HALF, lightPx, 0, Math.PI * 2);
        ctx.stroke();

        const lightFill = ctx.createRadialGradient(HALF, HALF, 2, HALF, HALF, lightPx);
        lightFill.addColorStop(0, 'rgba(251, 191, 36, 0.14)');
        lightFill.addColorStop(1, 'rgba(251, 191, 36, 0.0)');
        ctx.fillStyle = lightFill;
        ctx.fill();
        ctx.restore();
      }

      // 4. Rotating phosphor sweep wedge & leading beam
      const sweepAngle = ((elapsedSec * 1.45) % (Math.PI * 2)) - Math.PI * 0.5;
      const trailSpan = 0.65;
      const steps = 10;
      for (let s = 0; s < steps; s++) {
        const a0 = sweepAngle - ((s + 1) / steps) * trailSpan;
        const a1 = sweepAngle - (s / steps) * trailSpan;
        const alpha = (1 - s / steps) * 0.16;
        ctx.fillStyle = `rgba(45, 212, 191, ${alpha})`;
        ctx.beginPath();
        ctx.moveTo(HALF, HALF);
        ctx.arc(HALF, HALF, INNER_RADIUS, a0, a1);
        ctx.closePath();
        ctx.fill();
      }

      ctx.strokeStyle = 'rgba(94, 234, 212, 0.75)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(HALF, HALF);
      ctx.lineTo(
        HALF + Math.cos(sweepAngle) * INNER_RADIUS,
        HALF + Math.sin(sweepAngle) * INNER_RADIUS,
      );
      ctx.stroke();

      // 5. Fish school echo clouds (Lv 1-2: uniform phosphor green; Lv 3+: High-Value Gold/Orange; Lv 5: Deep Offshore rings; Golden School radiant star)
      const pulse = 0.78 + 0.22 * Math.sin(elapsedSec * 7.5);
      const hvUnlocked = Boolean(data.highValueHighlightUnlocked);
      for (let i = 0; i < data.schools.length; i++) {
        const sc = data.schools[i];
        // Heading-Up coordinates: +relRight -> +X, +relForward -> -Y (top of radar)
        const px = HALF + sc.relRight * scale;
        const py = HALF - sc.relForward * scale;
        const blobR = Math.max(5.5, sc.radius * scale * 1.25);

        const isGolden = Boolean(sc.isGoldenSchool);
        const isHv = Boolean(sc.isHighValue);
        const isDeep = Boolean(sc.isDeepOffshore);
        const isHot = isGolden || (hvUnlocked && isHv) || sc.densityScore >= 0.75;
        const intensityMod = isHot ? pulse : 1.0;

        if (isGolden) {
          // Radiant blinking Golden Fish School beacon (visible at ALL Sonar levels when within range!)
          ctx.save();
          const gWave = (elapsedSec * 1.1) % 1.0;
          const gGrad = ctx.createRadialGradient(px, py, 1, px, py, blobR * 1.75);
          gGrad.addColorStop(0, `rgba(254, 240, 138, ${0.96 * pulse})`);
          gGrad.addColorStop(0.5, `rgba(250, 204, 21, ${0.58 * pulse})`);
          gGrad.addColorStop(1, 'rgba(245, 158, 11, 0.0)');
          ctx.fillStyle = gGrad;
          ctx.beginPath();
          ctx.arc(px, py, blobR * 1.75, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = `rgba(253, 224, 71, ${(1 - gWave) * 0.95})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(px, py, blobR + 2 + gWave * 12, 0, Math.PI * 2);
          ctx.stroke();

          // Crisp 4-point golden star core
          const sr = Math.max(4.0, blobR * 0.62);
          ctx.fillStyle = '#fef9c3';
          ctx.strokeStyle = '#ca8a04';
          ctx.lineWidth = 1.0;
          ctx.beginPath();
          ctx.moveTo(px, py - sr);
          ctx.lineTo(px + sr * 0.36, py - sr * 0.36);
          ctx.lineTo(px + sr, py);
          ctx.lineTo(px + sr * 0.36, py + sr * 0.36);
          ctx.lineTo(px, py + sr);
          ctx.lineTo(px - sr * 0.36, py + sr * 0.36);
          ctx.lineTo(px - sr, py);
          ctx.lineTo(px - sr * 0.36, py - sr * 0.36);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();

          ctx.font = 'bold 7px ui-monospace, SFMono-Regular, monospace';
          ctx.fillStyle = '#fef08a';
          ctx.textAlign = 'center';
          ctx.fillText('HOÀNG KIM', px, py - blobR - 4);
          ctx.restore();
          continue;
        }

        // Soft outer echo cloud
        const grad = ctx.createRadialGradient(px, py, 1, px, py, blobR * 1.35);
        grad.addColorStop(
          0,
          getEchoColor(sc.densityScore, 0.88 * intensityMod, isHv, isDeep, hvUnlocked),
        );
        grad.addColorStop(
          0.55,
          getEchoColor(sc.densityScore, 0.44 * intensityMod, isHv, isDeep, hvUnlocked),
        );
        grad.addColorStop(0.99, getEchoColor(sc.densityScore, 0.0, isHv, isDeep, hvUnlocked));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(px, py, blobR * 1.35, 0, Math.PI * 2);
        ctx.fill();

        // Crisp high-density core speck (distinct bright gold diamond core for High-Value fish at Lv 3+)
        if (hvUnlocked && isHv) {
          ctx.save();
          ctx.strokeStyle = isDeep
            ? `rgba(251, 146, 60, ${0.85 * pulse})`
            : `rgba(250, 204, 21, ${0.82 * pulse})`;
          ctx.lineWidth = isDeep ? 1.5 : 1.15;
          ctx.beginPath();
          ctx.arc(px, py, blobR + (isDeep ? 3.8 : 2.2), 0, Math.PI * 2);
          ctx.stroke();

          if (isDeep) {
            const deepWave = (elapsedSec * 0.9) % 1.0;
            ctx.strokeStyle = `rgba(249, 115, 22, ${(1 - deepWave) * 0.85})`;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(px, py, blobR + 4 + deepWave * 9, 0, Math.PI * 2);
            ctx.stroke();

            ctx.font = 'bold 7px ui-monospace, SFMono-Regular, monospace';
            ctx.fillStyle = '#fed7aa';
            ctx.textAlign = 'center';
            ctx.fillText('SÂU', px, py - blobR - 4);
          }

          // Bright gold diamond center marker
          const dr = Math.max(2.6, blobR * 0.42);
          ctx.fillStyle = '#fef08a';
          ctx.beginPath();
          ctx.moveTo(px, py - dr);
          ctx.lineTo(px + dr, py);
          ctx.lineTo(px, py + dr);
          ctx.lineTo(px - dr, py);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        } else {
          ctx.fillStyle = isHot
            ? `rgba(167, 243, 208, ${0.92 * intensityMod})`
            : getEchoColor(sc.densityScore, 0.92, false, false, hvUnlocked);
          ctx.beginPath();
          ctx.arc(px, py, Math.max(2.2, blobR * 0.38), 0, Math.PI * 2);
          ctx.fill();
        }

        // Starter easy-school pulsing guidance ring for quick first haul
        if (sc.isStarterTarget) {
          const pingT = (elapsedSec * 0.85) % 1.0;
          const pingR = blobR + 3 + pingT * 13;
          ctx.save();
          ctx.strokeStyle = `rgba(250, 204, 21, ${(1 - pingT) * 0.9})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(px, py, pingR, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = `rgba(74, 222, 128, ${0.7 + 0.3 * Math.sin(elapsedSec * 6.5)})`;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([3, 2]);
          ctx.beginPath();
          ctx.arc(px, py, blobR + 4.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      // 5b. Live Purse-Seine Net polyline & blinking head buoy (Step 3C)
      if (data.netPoints.length >= 1) {
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < data.netPoints.length; i++) {
          const np = data.netPoints[i];
          const nx = HALF + np.relRight * scale;
          const ny = HALF - np.relForward * scale;
          if (i === 0) ctx.moveTo(nx, ny);
          else ctx.lineTo(nx, ny);
        }

        if (data.netClosed) {
          ctx.closePath();
          ctx.fillStyle = 'rgba(251, 146, 60, 0.16)';
          ctx.fill();
        } else {
          // Connect trailing end cleanly to boat center (0, 0)
          ctx.lineTo(HALF, HALF);
        }

        ctx.strokeStyle = data.netCanClose ? '#4ade80' : '#fb923c';
        ctx.lineWidth = 2.0;
        ctx.stroke();

        // Blinking head buoy dot at netPoints[0]
        const head = data.netPoints[0];
        const hx = HALF + head.relRight * scale;
        const hy = HALF - head.relForward * scale;
        const headBlink = Math.sin(elapsedSec * 9.0) > -0.15;

        if (headBlink) {
          ctx.fillStyle = 'rgba(255, 92, 32, 0.45)';
          ctx.beginPath();
          ctx.arc(hx, hy, 6.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = headBlink ? '#ff5722' : '#9a3412';
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(hx, hy, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // 5c. Floating Light Buoy (Phao Đèn Giữ Cá) glowing white/cyan beacon on Sonar
      if (data.lightBuoy) {
        const lbx = HALF + data.lightBuoy.relRight * scale;
        const lby = HALF - data.lightBuoy.relForward * scale;
        const lbPulse = 0.8 + 0.2 * Math.sin(elapsedSec * 6.5);

        ctx.save();
        const lbGrad = ctx.createRadialGradient(lbx, lby, 1, lbx, lby, 11 * lbPulse);
        lbGrad.addColorStop(0, 'rgba(240, 255, 255, 0.95)');
        lbGrad.addColorStop(0.45, 'rgba(45, 232, 212, 0.45)');
        lbGrad.addColorStop(1, 'rgba(45, 232, 212, 0.0)');
        ctx.fillStyle = lbGrad;
        ctx.beginPath();
        ctx.arc(lbx, lby, 11 * lbPulse, 0, Math.PI * 2);
        ctx.fill();

        // Crisp cyan-white star cross core
        ctx.strokeStyle = '#a5f3fc';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(lbx - 4.5, lby);
        ctx.lineTo(lbx + 4.5, lby);
        ctx.moveTo(lbx, lby - 4.5);
        ctx.lineTo(lbx, lby + 4.5);
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(lbx, lby, 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 6. Channel Buoy markers (small red/green diamonds)
      for (let i = 0; i < data.buoys.length; i++) {
        const b = data.buoys[i];
        const bx = HALF + b.relRight * scale;
        const by = HALF - b.relForward * scale;
        ctx.fillStyle = b.isStarboardGreen ? '#4ade80' : '#f87171';
        ctx.beginPath();
        ctx.moveTo(bx, by - 3.2);
        ctx.lineTo(bx + 2.8, by);
        ctx.lineTo(bx, by + 3.2);
        ctx.lineTo(bx - 2.8, by);
        ctx.closePath();
        ctx.fill();
      }

      // 6b. Online Multiplayer Remote Boats (cyan), NPC Boats (amber), & Pulsing Red SOS Distress Beacons
      for (let i = 0; i < data.remoteBoats.length; i++) {
        const rb = data.remoteBoats[i];
        const rx = HALF + rb.relRight * scale;
        const ry = HALF - rb.relForward * scale;
        const isNpc = Boolean(rb.isNpc);
        const isSos = Boolean(rb.sosActive);
        const distPx = Math.hypot(rx - HALF, ry - HALF);

        if (isSos) {
          ctx.save();
          if (distPx <= INNER_RADIUS - 6) {
            // Inside radar: expanding concentric crimson SOS waves + bright red dot + "SOS" tag
            const wave1 = (elapsedSec * 1.15) % 1.0;
            const wave2 = (elapsedSec * 1.15 + 0.5) % 1.0;
            for (const wt of [wave1, wave2]) {
              ctx.strokeStyle = `rgba(248, 113, 113, ${(1 - wt) * 0.95})`;
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.arc(rx, ry, 4 + wt * 17, 0, Math.PI * 2);
              ctx.stroke();
            }

            ctx.fillStyle = '#ef4444';
            ctx.strokeStyle = '#fef2f2';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(rx, ry, 4.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.font = 'bold 8px ui-monospace, SFMono-Regular, monospace';
            ctx.fillStyle = '#fecaca';
            ctx.textAlign = 'center';
            ctx.fillText('SOS', rx, ry - 7);
          } else {
            // Outside Sonar range: blinking red directional arrow pinned to outer bezel pointing toward SOS!
            const angle = Math.atan2(ry - HALF, rx - HALF);
            const rimR = INNER_RADIUS - 5;
            const ax = HALF + Math.cos(angle) * rimR;
            const ay = HALF + Math.sin(angle) * rimR;
            const blinkOn = Math.sin(elapsedSec * 9.5) > -0.25;

            ctx.translate(ax, ay);
            ctx.rotate(angle);
            ctx.fillStyle = blinkOn ? '#ef4444' : '#991b1b';
            ctx.strokeStyle = '#fef2f2';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(6.0, 0);
            ctx.lineTo(-4.8, -4.8);
            ctx.lineTo(-2.4, 0);
            ctx.lineTo(-4.8, 4.8);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }
          ctx.restore();
          continue;
        }

        if (distPx > INNER_RADIUS) continue;

        ctx.save();
        ctx.translate(rx, ry);

        // Subtle warm glow halo around vessel if its fishing lamps are ON
        if (rb.lightOn) {
          const glow = ctx.createRadialGradient(0, 0, 1, 0, 0, 10);
          glow.addColorStop(0, isNpc ? 'rgba(251, 191, 36, 0.55)' : 'rgba(56, 189, 248, 0.55)');
          glow.addColorStop(0.6, 'rgba(250, 204, 21, 0.22)');
          glow.addColorStop(1, 'rgba(56, 189, 248, 0.0)');
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(0, 0, 10, 0, Math.PI * 2);
          ctx.fill();
        }

        // Heading-Up rotation: Three.js +yaw is CCW, Canvas +rot is CW -> rotate by -relYaw
        ctx.rotate(-rb.relYaw);
        ctx.fillStyle = isNpc ? '#fbbf24' : '#38bdf8';
        ctx.strokeStyle = isNpc ? '#fef3c7' : '#f0f9ff';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(0, isNpc ? -5.6 : -6.2);
        ctx.lineTo(isNpc ? 3.8 : 4.2, isNpc ? 4.0 : 4.4);
        ctx.lineTo(0, isNpc ? 2.0 : 2.2);
        ctx.lineTo(isNpc ? -3.8 : -4.2, isNpc ? 4.0 : 4.4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Orange SAR rescue tug dot & label ahead of any online vessel being towed to port
        if (rb.towingActive) {
          const towPulse = 0.65 + 0.35 * Math.sin(elapsedSec * 7.5);
          ctx.fillStyle = `rgba(249, 115, 22, ${0.4 + towPulse * 0.45})`;
          ctx.beginPath();
          ctx.arc(0, -10.5, 5.2, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#f97316';
          ctx.strokeStyle = '#ffedd5';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(0, -10.5, 2.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          ctx.rotate(rb.relYaw);
          ctx.font = 'bold 7px ui-monospace, SFMono-Regular, monospace';
          ctx.fillStyle = '#fdba74';
          ctx.textAlign = 'center';
          ctx.fillText('SAR', 0, -14.5);
        }
        ctx.restore();
      }

      // 6b. Port Marker (blue harbor square inside 200m, or rim-pinned directional arrow if > 200m)
      if (data.portBlip) {
        const pb = data.portBlip;
        const px = HALF + pb.relRight * scale;
        const py = HALF - pb.relForward * scale;
        const distPx = Math.hypot(px - HALF, py - HALF);

        ctx.save();
        if (distPx <= INNER_RADIUS - 6) {
          // Inside radar range: crisp sky-blue pier square + white center
          ctx.fillStyle = 'rgba(56, 189, 248, 0.3)';
          ctx.beginPath();
          ctx.arc(px, py, 8.5, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#38bdf8';
          ctx.strokeStyle = '#f8fafc';
          ctx.lineWidth = 1.2;
          ctx.fillRect(px - 4, py - 4, 8, 8);
          ctx.strokeRect(px - 4, py - 4, 8, 8);
        } else {
          // Outside 200m: pin directional sky-blue arrow right on radar bezel rim pointing to Port
          const angle = Math.atan2(py - HALF, px - HALF);
          const rimR = INNER_RADIUS - 4;
          const ax = HALF + Math.cos(angle) * rimR;
          const ay = HALF + Math.sin(angle) * rimR;

          ctx.translate(ax, ay);
          ctx.rotate(angle);
          ctx.fillStyle = '#38bdf8';
          ctx.strokeStyle = '#020617';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(4.5, 0);
          ctx.lineTo(-4.0, -4.0);
          ctx.lineTo(-2.2, 0);
          ctx.lineTo(-4.0, 4.0);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }

      // 6c. Golden Fish School off-radar edge pointer arrow (unlocked from Radar Sonar Lv 2+)
      if (data.goldenSchool && data.sonarLevel >= 2) {
        const gs = data.goldenSchool;
        const gx = HALF + gs.relRight * scale;
        const gy = HALF - gs.relForward * scale;
        const distPx = Math.hypot(gx - HALF, gy - HALF);
        if (distPx > INNER_RADIUS - 6) {
          const angle = Math.atan2(gy - HALF, gx - HALF);
          const rimR = INNER_RADIUS - 4.5;
          const ax = HALF + Math.cos(angle) * rimR;
          const ay = HALF + Math.sin(angle) * rimR;
          const blink = Math.sin(elapsedSec * 7.5) > -0.25;

          ctx.save();
          ctx.translate(ax, ay);
          ctx.rotate(angle);
          ctx.fillStyle = blink ? '#facc15' : '#ca8a04';
          ctx.strokeStyle = '#fefce8';
          ctx.lineWidth = 1.15;
          ctx.beginPath();
          ctx.moveTo(5.8, 0);
          ctx.lineTo(-4.4, -4.4);
          ctx.lineTo(-2.1, 0);
          ctx.lineTo(-4.4, 4.4);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      // 7. Heading-Up Boat Marker fixed at radar center pointing UP
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#020617';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(HALF, HALF - 6.5);
      ctx.lineTo(HALF + 4, HALF + 5);
      ctx.lineTo(HALF, HALF + 3);
      ctx.lineTo(HALF - 4, HALF + 5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.restore();

      // Outer bezel ring
      ctx.strokeStyle = 'rgba(45, 212, 191, 0.4)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(HALF, HALF, INNER_RADIUS, 0, Math.PI * 2);
      ctx.stroke();
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [visible]);

  const nearest = sonar.nearestSchool;
  const gatherPct = nearest ? Math.round(nearest.attractionLevel * 100) : 0;

  return (
    <div
      style={{
        top: 'calc(0.5rem + var(--safe-top))',
        right: 'calc(0.5rem + var(--safe-right))',
      }}
      className="pointer-events-none fixed z-20 flex flex-col items-end gap-1 select-none sm:gap-1.5"
    >
      {/* Compact Header / Toggle Button */}
      <div className="pointer-events-auto flex items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleVisible}
          className="cursor-pointer rounded-lg border border-white/15 bg-slate-950/75 px-2 py-1 text-[10px] font-medium text-teal-200 shadow-lg backdrop-blur-md transition hover:border-teal-400/50 hover:bg-slate-900/90 hover:text-white sm:px-2.5 sm:text-[11px]"
        >
          Sonar {visible ? '▲' : '▼'}{' '}
          {!compact && <span className="font-mono text-[10px] text-slate-400">[R]</span>}
        </button>
      </div>

      {visible && (
        <div
          className={`pointer-events-auto rounded-2xl border border-teal-400/25 bg-slate-950/78 text-slate-100 shadow-2xl backdrop-blur-md ${
            compact ? 'w-[122px] p-1.5' : 'w-[196px] p-2.5'
          }`}
        >
          {/* Circular Radar Display */}
          <div className="flex justify-center">
            <canvas
              ref={canvasRef}
              width={RADAR_SIZE}
              height={RADAR_SIZE}
              className={compact ? 'block h-[110px] w-[110px]' : 'block h-[176px] w-[176px]'}
            />
          </div>

          {/* Compact Fishfinder Status Bar */}
          <div className={`border-t border-white/10 ${compact ? 'mt-1 space-y-0.5 pt-1 text-[10px]' : 'mt-2 space-y-1 pt-1.5 text-[11px]'}`}>
            {sonar.highValueHighlightUnlocked && !compact && (
              <div className="flex items-center justify-between text-[9px] text-slate-400">
                <span className="font-mono font-semibold text-amber-300">
                  Radar Lv.{sonar.sonarLevel}
                  {sonar.deepOffshoreDetectUnlocked ? ' · Dò tầng sâu' : ' · Cá quý ★'}
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-flex items-center gap-0.5 text-emerald-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    Nhỏ
                  </span>
                  <span className="inline-flex items-center gap-0.5 text-amber-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                    Quý
                  </span>
                </span>
              </div>
            )}
            {sonar.goldenSchool && (
              <div className="flex items-center justify-between gap-1 rounded border border-amber-300/45 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-200">
                <span className="truncate">✨ Hoàng Kim</span>
                <span className="shrink-0 font-mono tabular-nums text-amber-100">
                  {Math.round(sonar.goldenSchool.distance)}m ·{' '}
                  {Math.floor(sonar.goldenSchool.remainingSeconds / 60)}:
                  {String(sonar.goldenSchool.remainingSeconds % 60).padStart(2, '0')}
                </span>
              </div>
            )}
            {nearest ? (
              <>
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`truncate font-semibold ${
                      sonar.highValueHighlightUnlocked && nearest.isHighValue
                        ? 'text-amber-300'
                        : 'text-teal-200'
                    }`}
                  >
                    {sonar.highValueHighlightUnlocked && nearest.isHighValue ? '★ ' : ''}
                    {nearest.speciesName}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-slate-300 tabular-nums">
                    {Math.round(nearest.distance)}m{!compact ? ` · ${Math.abs(nearest.depth).toFixed(1)}m sâu` : ''}
                  </span>
                </div>

                {sonar.engineWarning || nearest.spooked ? (
                  <div className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-medium text-rose-300">
                    Giảm ga! Cá đang hoảng
                  </div>
                ) : gatherPct > 0 ? (
                  <div className="space-y-0.5">
                    <div className="flex items-center justify-between text-[9px]">
                      <span className="truncate text-amber-300">
                        {gatherPct >= 85 ? 'Cá nổi sát mặt!' : 'Đang gom đèn'}
                      </span>
                      <span className="font-mono font-bold text-amber-200 tabular-nums">
                        {gatherPct}%
                      </span>
                    </div>
                    <div className="h-1 overflow-hidden rounded-full bg-slate-800">
                      <div
                        style={{ width: `${gatherPct}%` }}
                        className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-amber-400 to-orange-500 transition-[width] duration-150"
                      />
                    </div>
                  </div>
                ) : !compact ? (
                  <div className="text-[10px] text-slate-400">
                    {sonar.lightActive
                      ? 'Lại gần (<85m) & chạy chậm để gom cá'
                      : 'Bật đèn [L] ban đêm để dụ cá nổi'}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="py-0.5 text-center text-[10px] text-slate-400">
                Không có cá (&lt;{Math.round(sonar.rangeMeters)}m)
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
