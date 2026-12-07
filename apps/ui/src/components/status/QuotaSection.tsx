/**
 * 状态栏「用量」浮层最上面的「订阅额度」一节：一个成员一张卡，卡里一个号一行，
 * 两档各写剩余和重置，用完醒目（参考包「额度卡片」）。
 */
import { useEffect, useState } from 'react';
import { useQuotaRows } from '../../host/kit/activity-store';
import { memberDisplayName, sealText, useMemberLook, useService, WORKSPACE } from '@host';
import {
  accountText,
  QUOTA_WINDOWS,
  quotaLevel,
  quotaMembers,
  remainingPercent,
  remainingText,
  resetText,
  sourceText,
  visibleAccounts,
  type QuotaMember,
  type QuotaRow,
} from './quota-view';
import './quota-card.css';

/** 倒计时一分钟走一次：挂着的时候每分钟换一次「现在」。 */
export function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function QuotaAccount({ row, now }: { readonly row: QuotaRow; readonly now: number }) {
  const known = row.five_hour !== undefined || row.weekly !== undefined;
  return (
    <div className="quota-account" data-kind="quota-account" data-account={row.account}>
      <p className="quota-account-name">
        <span>{accountText(row)}</span>
        {row.current && <span className="quota-current">在用</span>}
      </p>
      {row.suspectSwitched && <p className="quota-switched">可能换了账号，下次查到再更新</p>}
      {!known ? (
        <p className="quota-source">还没拿到这个号的额度</p>
      ) : (
        <>
          <div className="quota-windows">
            {QUOTA_WINDOWS.map(({ key, label }) => {
              const slot = row[key];
              if (slot === undefined) return null;
              const level = quotaLevel(slot, now);
              return (
                <div
                  key={key}
                  className="quota-window"
                  data-kind="quota-window"
                  data-window={key}
                  data-level={level}
                >
                  <span className="quota-window-label">{label}</span>
                  <span className="quota-remaining">
                    {remainingText(slot, now)}
                    {level === 'low' && <span className="quota-low"> 快用完</span>}
                  </span>
                  <span className="quota-reset">{resetText(slot.resetAt, now)}</span>
                  {(level === 'ok' || level === 'low') && (
                    <span className="quota-bar" role="presentation">
                      <span style={{ width: `${remainingPercent(slot)}%` }} />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          <p className="quota-source">{sourceText(row, now)}</p>
        </>
      )}
    </div>
  );
}

function QuotaMemberCard({ member, now }: { readonly member: QuotaMember; readonly now: number }) {
  const look = useMemberLook(useService(WORKSPACE));
  const [expanded, setExpanded] = useState(false);
  const label = memberDisplayName(look(member.memberId).label, member.memberId);
  const { shown, folded } = visibleAccounts(member.accounts, expanded);
  return (
    <section className="quota-card" data-kind="quota-card" data-member={member.memberId}>
      <p className="quota-card-head">
        <span
          className="quota-seal"
          style={{ background: look(member.memberId).color }}
          aria-hidden="true"
        >
          {sealText(label)}
        </span>
        <span className="quota-card-name">{label}</span>
        {member.exhausted && <span className="quota-out-tag">用完</span>}
      </p>
      {shown.map((row) => (
        <QuotaAccount key={row.account} row={row} now={now} />
      ))}
      {folded > 0 && (
        <button
          type="button"
          className="link-btn quota-more"
          aria-expanded={false}
          onClick={() => setExpanded(true)}
        >
          还有 {folded} 个号
        </button>
      )}
    </section>
  );
}

/** 「订阅额度」一节：一条都没有时说还没拿到，有就一个成员一张卡。 */
export function QuotaSection() {
  const rows = useQuotaRows();
  const now = useMinuteNow();
  const members = quotaMembers(rows, now);
  return (
    <div className="quota-section" data-kind="quota-section">
      <p className="popover-head">订阅额度</p>
      {members.length === 0 ? (
        <p className="usage-empty">还没拿到额度。成员用起来、或报出额度用完时会记下</p>
      ) : (
        members.map((member) => <QuotaMemberCard key={member.memberId} member={member} now={now} />)
      )}
    </div>
  );
}
