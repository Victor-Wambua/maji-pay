import { NAIROBI_OFFSET_MS } from './time.ts';

/**
 * A synthetic paybill statement for the demo and the tests. Every receipt is made up and no row names a person. It
 * is built to show each outcome the importer has: exact matches (however the account was typed), a wrong account number
 * one swap away, a letter typed for a digit, the prefix left off, a number that matches nobody, a blank account, a
 * repeated receipt, a prompt payment already on the books, money going out, a failed row and an amount with cents.
 */
export const SAMPLE_KNOWN_PROMPT_RECEIPT = 'SEEDPRM001';

const pad = (n: number) => String(n).padStart(2, '0');
function stamp(ms: number): string {
  const d = new Date(ms + NAIROBI_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function sampleStatement(nowMs: number): string {
  const H = 3_600_000;
  const rows: [string, number, string, string, string, string, string][] = [
    // receipt, hours ago, status, paid in, withdrawn, account, payer (masked)
    ['SMP0000001', 40, 'Completed', '650.00', '', 'kj 0103', '2547****011'],
    ['SMP0000002', 36, 'Completed', '600.00', '', 'KJ-0106', '2547****007'],
    ['SMP0000003', 33, 'Completed', '800.00', '', 'KJ-0280', '2547****007'],
    ['SMP0000004', 30, 'Completed', '500.00', '', 'KJ-O301', '2547****019'],
    ['SMP0000005', 27, 'Completed', '450.00', '', '0102', '2547****023'],
    ['SMP0000006', 24, 'Completed', '300.00', '', 'KJ-0999', '2547****031'],
    ['SMP0000007', 22, 'Completed', '200.00', '', '', '2547****035'],
    ['SMP0000001', 40, 'Completed', '650.00', '', 'kj 0103', '2547****011'],
    [SAMPLE_KNOWN_PROMPT_RECEIPT, 20, 'Completed', '400.00', '', 'KJ-0104', '2547****007'],
    ['SMP0000008', 18, 'Completed', '', '35.00', '', ''],
    ['SMP0000009', 12, 'Failed', '800.00', '', 'KJ-0105', '2547****041'],
    ['SMP0000010', 6, 'Completed', '1,500.50', '', 'KJ-0301', '2547****043'],
    ['SMP0000011', 3, 'Completed', '700.00', '', 'KJ-0108', '2547****029'],
  ];
  const header =
    'Receipt No.,Completion Time,Details,Transaction Status,Paid In,Withdrawn,A/C No.,Other Party Info';
  const lines = rows.map(([receipt, ago, status, paid, out, acc, payer]) =>
    [
      receipt,
      stamp(nowMs - ago * H),
      out ? 'Charges' : 'Pay Bill',
      status,
      paid ? `"${paid}"` : '',
      out,
      acc,
      payer,
    ].join(','),
  );
  return [header, ...lines].join('\n') + '\n';
}
