import { simulateCrash } from './physics.js';

export function analyzeAllCrashes(crashes, thrusterConfig) {
  const results = [];
  let savedCount = 0;
  let survivableCount = 0;
  let structuralFailCount = 0;
  let unsaveableCount = 0;

  for (const crash of crashes || []) {
    const sim = simulateCrash(crash, thrusterConfig);
    const code = sim.metrics.thruster.outcomeCode;

    if (code === 'SAVED') savedCount++;
    else if (code === 'SURVIVABLE') survivableCount++;
    else if (code === 'STRUCTURAL_FAIL') structuralFailCount++;
    else unsaveableCount++;

    results.push({
      crash,
      crashId: crash.id,
      flight: crash.flight,
      airline: crash.airline,
      date: crash.date,
      year: crash.year,
      location: crash.location,
      category: crash.category,
      aircraftModel: crash.aircraft?.model || '',
      soulsOnBoard: crash.soulsOnBoard ?? 0,
      fatalities: crash.fatalities ?? 0,
      survivors: crash.survivors ?? 0,
      baselineImpactTimeS: sim.baselineImpactTimeS,
      thrusterIgnitionTimeS: sim.thrusterIgnitionTimeS,
      metrics: sim.metrics
    });
  }

  return {
    total: results.length,
    savedCount,
    survivableCount,
    structuralFailCount,
    unsaveableCount,
    results
  };
}
