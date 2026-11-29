"use client";

import { useId, useState } from "react";
import type { MethodRecord } from "@/lib/calibration";
import { expectedProfit, fillOrder, lean, perYear, PROVEN_AFTER } from "@/lib/forecast";
import type { ConsensusResult, Market } from "@/lib/types";

// "Where we disagree with the market" (DESIGN.md): shown after a live debate when the specialists and the crowd
// differ enough to matter. It states the lean, what a trade would pay, and the risks, and it only words the
// committee as having an edge once the current method has out-scored the crowd on PROVEN_AFTER resolved markets.

const pct = (p: number) => `${Math.round(p * 100)}%`;
const cents = (p: number) => `${Math.round(p * 100)}¢`;
const money = (x: number) => `$${Math.abs(x).toFixed(x !== 0 && Math.abs(x) < 10 ? 2 : 0)}`;
const signed = (x: number) => `${x >= 0 ? "+" : "−"}${money(x)}`;

const THIN_SPREAD = 0.05; // 5¢ or wider between the best bid and ask
const THIN_DEPTH = 2000; // under $2,000 of orders within 5¢ of the price

export function Disagreement({ market, result, current }: { market: Market; result: ConsensusResult; current: MethodRecord | null }) {
  const [stake, setStake] = useState(100);
  const stakeId = useId();
  const specialists = result.committeeProb ?? result.prob;
  const crowd = market.marketProb;
  const l = lean(specialists, crowd);
  if (!l) return null;

  const side = l.side;
  const forSide = (p: number) => (side === "YES" ? p : 1 - p);
  const quote = market.quote;
  const offers = quote ? (side === "YES" ? quote.yes : quote.no) : [];
  const best = offers[0]?.price;
  const fill = quote && offers.length ? fillOrder(offers, stake, quote.fees) : null;
  const cost = fill ? fill.spent + fill.fees : 0;
  const days = market.closes ? (new Date(market.closes).getTime() - Date.now()) / 864e5 : NaN;
  const months = Number.isFinite(days) ? Math.max(1, Math.round(days / 30.4)) : null;
  const yearly = fill && fill.contracts && days > 60 ? perYear(fill.contracts - cost, cost, days) : null;
  const thin = quote ? quote.spread >= THIN_SPREAD || quote.depthNearPrice < THIN_DEPTH : false;
  const proven = !!current?.beatsCrowd;

  return (
    <section className="edge" aria-label="Where we disagree with the market">
      <div className="eyebrow">Where we disagree with the market</div>
      <h2 className="edge-title">Our specialists lean {l.tier} toward {side}</h2>
      <p className="edge-sub">
        Specialists <b>{pct(specialists)} YES</b> · Market <b>{pct(crowd)} YES</b> · Final call {pct(result.prob)} YES, after weighing in the market
      </p>

      {best !== undefined && (
        <p className="edge-lead">
          {side} costs <b>{cents(best)}</b> and pays <b>$1</b> if the market resolves {side}: <b>${(1 / best).toFixed(2)} back for every $1</b>. The market
          implies {side} is {pct(forSide(crowd))} likely; our specialists put it at {pct(forSide(specialists))}.{" "}
          {proven
            ? `Our committee has out-scored the market on ${current!.resolved} resolved markets, and it thinks ${side} is underpriced here.`
            : `If our specialists are right, the market is underpricing ${side}.`}
        </p>
      )}

      {fill && (
        <div className="calc">
          <div className="calc-in">
            <label htmlFor={stakeId}>If you put in</label>
            <div className="stake">
              <span className="v">${stake}</span>
              <input id={stakeId} type="range" min={10} max={500} step={10} value={stake} onChange={(e) => setStake(Number(e.target.value))} />
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              on <b>{side}</b>: {fill.contracts.toLocaleString("en-US")} contract{fill.contracts === 1 ? "" : "s"} at {fill.contracts ? `${(fill.avgPrice * 100).toFixed(1)}¢` : "—"} on average
              {fill.fees > 0 ? `, plus about ${money(fill.fees)} in ${market.platform} fees (estimated)` : ""}.
            </p>
          </div>
          <div className="calc-out" aria-live="polite">
            <div className="row win">
              <span>If it resolves {side}</span>
              <b>{money(fill.contracts)} back <span className="d">({signed(fill.contracts - cost)})</span></b>
            </div>
            <div className="row lose">
              <span>If it resolves {side === "YES" ? "NO" : "YES"}</span>
              <b>you lose {money(cost)}</b>
            </div>
            <div className="ev" aria-label="Expected result">
              <span className="k">Expected result</span>
              <span>by our specialists <b>{signed(expectedProfit(fill, forSide(specialists)))}</b></span>
              <span>by our final call <b>{signed(expectedProfit(fill, forSide(result.prob)))}</b></span>
              <span>by the market <b>{signed(expectedProfit(fill, forSide(crowd)))}</b></span>
            </div>
          </div>
          {fill.unspent >= 1 && (
            <p className="calc-note">
              Only {fill.contracts.toLocaleString("en-US")} contracts are on offer at these prices, so {money(fill.unspent)} of your stake wouldn&apos;t be used.
            </p>
          )}
        </div>
      )}

      <ul className="edge-risks">
        <li>
          <b>{proven ? "Track record:" : "Not proven yet:"}</b>{" "}
          {current && current.resolved > 0 && current.committeeBrier !== null && current.crowdBrier !== null
            ? `on ${current.resolved} resolved market${current.resolved === 1 ? "" : "s"}, the current method scores ${current.committeeBrier.toFixed(3)} against the market's ${current.crowdBrier.toFixed(3)} (Brier, lower is better).`
            : "no market called with the current method has resolved yet."}
          {!proven && ` Until it has beaten the market on ${PROVEN_AFTER}+ resolved markets, treat this as an argument, not an edge.`}
        </li>
        {quote &&
          (thin ? (
            <li>
              <b>Thin market:</b> about ${Math.round(quote.depthNearPrice).toLocaleString("en-US")} of orders near the price and a {Math.round(quote.spread * 100)}¢ spread. A
              price like this can be a few traders&apos; opinion, and selling before the end may be hard.
            </li>
          ) : (
            <li>
              <b>Liquidity:</b> about ${Math.round(quote.depthNearPrice).toLocaleString("en-US")} of orders near the price, {Math.round(quote.spread * 100)}¢ spread.
            </li>
          ))}
        {months !== null && (
          <li>
            <b>Locked up:</b> your money is tied up until {market.resolves} (about {months} month{months === 1 ? "" : "s"})
            {yearly !== null ? `; if right, that's roughly ${Math.round(yearly * 100)}% a year` : ""}.
          </li>
        )}
        <li>You can lose everything you put in. This is analysis, not financial advice.</li>
      </ul>

      {market.url && (
        <a className="btn btn-dark" href={market.url} target="_blank" rel="noopener noreferrer">
          View on {market.platform} ↗
        </a>
      )}
    </section>
  );
}
