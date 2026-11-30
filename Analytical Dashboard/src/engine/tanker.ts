import productConfig from '../../../product-config.json';

export interface TankerRecommendation {
  requiredVolumeLtr: number;
  tankerLabel: string;
  installedTankLabel: string;
  installedTankCapacityLtr: number | null;
  availableUllageLtr: number | null;
  safePesoFillLimitLtr: number | null;
  ullageCapped: boolean;
}

export function parseTankCapacityLitres(tankCap?: string | number | null): number | null {
  if (tankCap === null || tankCap === undefined) return null;
  if (typeof tankCap === 'number' && Number.isFinite(tankCap) && tankCap > 0) {
    return tankCap <= 100 ? tankCap * 1000 : tankCap;
  }
  const raw = String(tankCap).trim().toUpperCase();
  if (!raw) return null;
  const klMatch = raw.match(/^(\d+(?:\.\d+)?)\s*KL$/i);
  if (klMatch) return Number(klMatch[1]) * 1000;
  const ltrMatch = raw.match(/^(\d+(?:\.\d+)?)\s*(?:L|LTR|LITRES?)?$/i);
  if (ltrMatch) {
    const num = Number(ltrMatch[1]);
    return num > 0 ? (num <= 100 ? num * 1000 : num) : null;
  }
  return null;
}

export function formatInstalledStationTank(tankCap?: string | number | null): string {
  const capLtr = parseTankCapacityLitres(tankCap);
  if (!capLtr) return 'Unrecorded Tank';
  const kl = Number((capLtr / 1000).toFixed(1));
  return `${kl} KL Station Tank`;
}

/**
 * Computes LPG replenishment quantity needed for a station's installed storage tank
 * (typically 7.5 KL, 10 KL, or 20 KL underground/aboveground storage vessels),
 * respecting physical tank ullage and reporting PESO 85% safe liquid fill space.
 */
export function recommendTanker(
  dailyBurnLtr: number,
  stockLtr: number,
  coverDays = productConfig.analytics.targetCoverDays,
  tankCap?: string | number | null,
): TankerRecommendation {
  const safeStock = Math.max(0, stockLtr);
  const demandDeficitLtr = Math.max(0, Math.round(dailyBurnLtr * coverDays - safeStock));
  const capacityLtr = parseTankCapacityLitres(tankCap);
  const installedTankLabel = formatInstalledStationTank(tankCap);
  const availableUllageLtr = capacityLtr !== null ? Math.max(0, Math.round(capacityLtr - safeStock)) : null;
  const safePesoFillLimitLtr =
    capacityLtr !== null ? Math.max(0, Math.round(capacityLtr * 0.85 - safeStock)) : null;

  const ullageCapped = availableUllageLtr !== null && demandDeficitLtr > availableUllageLtr;
  const requiredVolumeLtr =
    availableUllageLtr !== null ? Math.min(demandDeficitLtr, availableUllageLtr) : demandDeficitLtr;

  if (requiredVolumeLtr <= 0) {
    return {
      requiredVolumeLtr: 0,
      tankerLabel: `No refill needed for ${coverDays}-day target`,
      installedTankLabel,
      installedTankCapacityLtr: capacityLtr,
      availableUllageLtr,
      safePesoFillLimitLtr,
      ullageCapped: false,
    };
  }

  const refillKl = (requiredVolumeLtr / 1000).toFixed(1);
  const tankSuffix = capacityLtr !== null ? ` (${Number((capacityLtr / 1000).toFixed(1))} KL Tank)` : '';

  return {
    requiredVolumeLtr,
    tankerLabel: `Refill ${refillKl} KL${tankSuffix}`,
    installedTankLabel,
    installedTankCapacityLtr: capacityLtr,
    availableUllageLtr,
    safePesoFillLimitLtr,
    ullageCapped,
  };
}
