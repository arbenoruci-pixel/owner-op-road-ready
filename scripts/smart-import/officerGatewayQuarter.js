import {material, parseStatementCsv, quarterPeriod} from './core.js';
import {listGatewaySources, readGatewaySourceFile} from './gatewayArchive.js';

// Read the carrier's originals without importing them into its operating ledger.
export async function readOfficerGatewayQuarter({accountId, truck, quarter, signal}, api = {}) {
  if (!accountId || !String(truck || '').trim()) throw Error('Choose a signed-in account and a truck.');
  const period = quarterPeriod(quarter);
  const list = api.list || listGatewaySources;
  const open = api.open || readGatewaySourceFile;
  const available = await list({accountId});
  const sources = [], rows = [], warnings = [];
  for (const source of available) {
    signal?.throwIfAborted();
    if (source.periodEnd && source.periodEnd < period.start || source.periodStart && source.periodStart > period.end) continue;
    try {
      const file = await open({accountId, source});
      const parsed = parseStatementCsv(await file.text(), source.fileName, {
        kind:'mileage', mileageUnit:'mi', truck, workspaceId:accountId, periodStart:period.start, periodEnd:period.end,
      });
      if (!parsed.gatewaySelection) throw Error('A dated, vehicle-specific Motive jurisdiction export is needed.');
      if (!parsed.valid) {
        // A rolling fleet original can contain only other units or dates. Its
        // absence of rows for this selection supplies no zero-mile observation.
        const excluded = parsed.gatewaySelection.excludedTruck + parsed.gatewaySelection.excludedDates;
        if (excluded && !parsed.rows.length && parsed.issues.every(issue => issue.row === 'file')) continue;
        throw Error(parsed.issues[0]?.message || 'Review the original mileage report.');
      }
      sources.push(source);
      for (const row of parsed.rows) {
        rows.push({...row, officerGatewaySourceId:source.id, sourceDocumentId:source.id, sourceSha256:source.sha256});
      }
    } catch (error) {
      warnings.push(`${source.fileName}: ${error.message || 'Could not verify the original.'}`);
    }
  }
  signal?.throwIfAborted();
  return {sources, rows, warnings, status:warnings.length ? 'partial' : 'ready'};
}

export function withOfficerGatewayRows(owner, rows) {
  if (!rows?.length) return owner;
  const local = owner.mileageImports || [];
  // Overlapping verified exports or a manually filed copy can describe the
  // same physical segment under different provider-account labels. A changed
  // value stays visible to canonicalMileage's conflict checks.
  const identity = row => row.segmentSource === 'motive_jurisdiction' && JSON.stringify([
    row.workspaceId || row.companyId || '', row.odoStart, row.odoEnd, material(row,'mileage'),
  ]);
  const seen = new Set(local.map(identity).filter(Boolean));
  const additions = rows.filter(row => {
    const key = identity(row);
    if (key && seen.has(key)) return false;
    if (key) seen.add(key);
    return true;
  });
  return additions.length ? {...owner, mileageImports:[...local, ...additions]} : owner;
}
