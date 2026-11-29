import { bandLabel } from '../../domain/tariff.ts';
import type { StatementEntry } from '../../server/services/accounts.ts';
import type { BillView } from '../../server/services/billing.ts';
import type { ReceiptView } from '../../server/services/payments.ts';
import { formatPeriod } from '../../shared/time.ts';
import { date, dateOnly, dateTime, kes, num, receiptNo } from '../format.ts';
import { S } from '../strings.ts';
import { Table, TBody, Td, Th, THead, Tr } from '../ui.tsx';

/** The bill as a page of paper: A5 when printed. Names are shown to the office only; a customer's own bill has none. */
export function BillSheet({ bill, scheme }: { bill: BillView; scheme: string }) {
  const forward = bill.previousBalance;
  return (
    <article className="sheet bill-sheet" aria-labelledby="page-title">
      <div className="masthead">
        <div>
          <p className="small muted">{scheme}</p>
          <h1 id="page-title" tabIndex={-1}>
            {S.bill.heading}
          </h1>
          <p className="small">{formatPeriod(bill.period)}</p>
        </div>
        <div className="right">
          <p className="small muted">{S.bill.account}</p>
          <p className="mono">
            <strong>{bill.accountNo}</strong>
          </p>
          {bill.customerName && <p className="small">{bill.customerName}</p>}
          <p className="small muted">{bill.landmark}</p>
        </div>
      </div>
      <dl className="figures">
        <div>
          <dt>{S.bill.billDate}</dt>
          <dd className="small">{dateOnly(bill.billDate)}</dd>
        </div>
        <div>
          <dt>{S.bill.dueDate}</dt>
          <dd className="small">{dateOnly(bill.dueDate)}</dd>
        </div>
        <div>
          <dt>{S.bill.use}</dt>
          <dd className="num">{num(bill.useM3)} m³</dd>
        </div>
      </dl>
      <Table caption={S.bill.heading}>
        <THead>
          <Th>{S.bill.item}</Th>
          <Th num>{S.bill.used}</Th>
          <Th num>{S.bill.rate}</Th>
          <Th num>KES</Th>
        </THead>
        <TBody>
          {bill.lines.map((l) => (
            <Tr key={`${l.kind}-${l.seq}`}>
              <Td label={S.bill.item}>
                {l.kind === 'standing'
                  ? S.bill.standing
                  : bandLabel({ seq: l.seq, fromM3: l.fromM3 ?? 1, toM3: l.toM3 })}
              </Td>
              <Td label={S.bill.used} num>
                {l.kind === 'standing' ? '' : num(l.m3)}
              </Td>
              <Td label={S.bill.rate} num>
                {l.kind === 'standing' ? '' : num(l.rate)}
              </Td>
              <Td label="KES" num>
                {num(l.amount)}
              </Td>
            </Tr>
          ))}
          <Tr>
            <Td label={S.bill.item}>
              <strong>{S.bill.thisMonth}</strong>
            </Td>
            <Td label={S.bill.used} num>
              <strong>{num(bill.useM3)}</strong>
            </Td>
            <Td label={S.bill.rate} num>
              {''}
            </Td>
            <Td label="KES" num>
              <strong>{num(bill.total)}</strong>
            </Td>
          </Tr>
          {forward !== 0 && (
            <Tr>
              <Td label={S.bill.item}>{forward > 0 ? S.bill.forward : S.bill.forwardCredit}</Td>
              <Td label={S.bill.used} num>
                {''}
              </Td>
              <Td label={S.bill.rate} num>
                {''}
              </Td>
              <Td label="KES" num>
                {forward > 0 ? num(forward) : `−${num(-forward)}`}
              </Td>
            </Tr>
          )}
        </TBody>
      </Table>
      <p className="due-line">
        {S.bill.due}: <strong className="num">{kes(bill.amountDue)}</strong>
      </p>
      <p className="small">
        {S.bill.remaining}: <strong className="num">{kes(bill.remaining)}</strong>
      </p>
      {bill.estimated && <p className="small">{S.bill.estimatedNote}</p>}
      {!bill.estimated && bill.trueUp.estimatedPending > 0 && (
        <p className="small">{S.bill.trueUp(bill.trueUp.estimatedPending)}</p>
      )}
      {bill.trueUp.creditM3 > 0 && <p className="small">{S.bill.credit(bill.trueUp.creditM3)}</p>}
      <p className="small muted">{S.bill.payHow}</p>
      <p className="small muted">
        {bill.tariffName}. {S.bill.sample}
      </p>
    </article>
  );
}

/** The receipt as a page of paper: A5 when printed. */
export function ReceiptSheet({ view }: { view: ReceiptView }) {
  const simulated = view.provider === 'simulator' || view.provider === 'gateway_mock';
  const after = view.balanceAfter;
  return (
    <article className="sheet receipt-sheet" aria-labelledby="page-title">
      <div className="masthead">
        <div>
          <p className="small muted">{view.scheme}</p>
          <h1 id="page-title" tabIndex={-1}>
            {S.receipt.heading}
          </h1>
        </div>
        <div className="right">
          <p className="small muted">{S.receipt.number}</p>
          <p className="mono">
            <strong>{receiptNo(view.number)}</strong>
          </p>
        </div>
      </div>
      <dl className="figures">
        <div>
          <dt>{S.receipt.date}</dt>
          <dd className="small">{dateTime(view.issuedAt)}</dd>
        </div>
        <div>
          <dt>{S.receipt.channel}</dt>
          <dd className="small">{S.receipt.channelNames[view.channel] ?? view.channel}</dd>
        </div>
        <div>
          <dt>{S.receipt.mpesa}</dt>
          <dd className="small mono">{view.mpesaReceipt}</dd>
        </div>
        <div>
          <dt>{S.receipt.account}</dt>
          <dd className="small mono">{view.accountNo}</dd>
        </div>
        {view.customerName && (
          <div>
            <dt>{S.receipt.customer}</dt>
            <dd className="small">{view.customerName}</dd>
          </div>
        )}
        <div className="big">
          <dt>{S.receipt.amount}</dt>
          <dd className="num">{kes(view.amount)}</dd>
        </div>
      </dl>
      <p className="small">
        {S.receipt.balanceBefore}: <strong className="num">{kes(Math.abs(view.balanceBefore))}</strong>
        {view.balanceBefore < 0 && ` ${S.receipt.credit}`}. {S.receipt.balanceAfter}:{' '}
        <strong className="num">{kes(Math.abs(after))}</strong>
        {after < 0 && ` ${S.receipt.credit}`}.
      </p>
      {view.note && <p className="small">{view.note}</p>}
      {simulated && <p className="small muted">{S.receipt.simulated}</p>}
    </article>
  );
}

/** One account's statement: A4 when printed. */
export function StatementSheet({
  entries,
  account,
  name,
  scheme,
  preparedOn,
}: {
  entries: StatementEntry[];
  account: string;
  name: string;
  scheme: string;
  preparedOn: number;
}) {
  const balance = entries.at(-1)?.balance ?? 0;
  return (
    <article className="sheet wide statement-sheet" aria-labelledby="page-title">
      <div className="masthead">
        <div>
          <p className="small muted">{scheme}</p>
          <h1 id="page-title" tabIndex={-1}>
            {S.statement.heading}
          </h1>
        </div>
        <div className="right">
          <p className="mono">
            <strong>{account}</strong>
          </p>
          {name && <p className="small">{name}</p>}
          <p className="small muted">{S.statement.prepared(date(preparedOn))}</p>
        </div>
      </div>
      {entries.length === 0 ? (
        <p>{S.statement.empty}</p>
      ) : (
        <Table caption={S.statement.caption}>
          <THead>
            <Th>{S.statement.date}</Th>
            <Th>{S.statement.detail}</Th>
            <Th>{S.statement.reference}</Th>
            <Th num>{S.statement.owed}</Th>
            <Th num>{S.statement.paid}</Th>
            <Th num>{S.statement.balance}</Th>
          </THead>
          <TBody>
            {entries.map((e, i) => (
              <Tr key={`${e.at}-${i}`}>
                <Td label={S.statement.date}>{date(e.at)}</Td>
                <Td label={S.statement.detail}>{e.description}</Td>
                <Td label={S.statement.reference}>
                  <span className="mono small">{e.ref}</span>
                </Td>
                <Td label={S.statement.owed} num>
                  {e.debit ? num(e.debit) : ''}
                </Td>
                <Td label={S.statement.paid} num>
                  {e.credit ? num(e.credit) : ''}
                </Td>
                <Td label={S.statement.balance} num>
                  {balanceText(e.balance)}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      )}
      <p className="due-line">
        {S.statement.closing}: <strong className="num">{kes(Math.abs(balance))}</strong>
        {balance < 0 && ` ${S.receipt.credit}`}
      </p>
      <p className="small muted">{S.bill.sample}</p>
    </article>
  );
}

const balanceText = (n: number): string => (n < 0 ? `−${num(-n)}` : num(n));
