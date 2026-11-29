import { tenthsOfPercent } from '../shared/money.ts';

export interface NonRevenueWater {
  producedM3: number;
  billedM3: number;
  /** Produced minus billed. Negative means more was billed than the source meter recorded: check the source meter. */
  lossM3: number;
  /** Loss as tenths of a percent of what was produced; 243 is 24.3 %. Zero when nothing was produced or the loss is negative. */
  lossTenths: number;
  /** Cubic metres billed on estimates, which the figure includes and which may be wrong either way. */
  estimatedM3: number;
  /** Plain statement of what the figure includes. */
  caveat: string;
}

/**
 * Non-revenue water: water put into the network minus water billed. It includes real leaks, bursts and illegal
 * connections but also meter under-registration, unmetered use (fire fighting, flushing, a public kiosk) and the
 * estimates billed for unreadable meters. It is an indicator, not a diagnosis.
 */
export function nonRevenueWater(producedM3: number, billedM3: number, estimatedM3: number): NonRevenueWater {
  const lossM3 = producedM3 - billedM3;
  return {
    producedM3,
    billedM3,
    lossM3,
    lossTenths: tenthsOfPercent(lossM3, producedM3),
    estimatedM3,
    caveat:
      'Includes leaks and illegal use, but also meters that read low, unmetered use and estimated bills. A guide to where to look, not a measure of leakage.',
  };
}
