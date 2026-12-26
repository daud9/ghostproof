import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  GHOST_FORMULA_TEXT,
  caseTimeline,
  completenessLabel,
  filterCases,
  filterPrograms,
  ghostScore,
  median,
  paginate,
  passportStats,
  percentile,
  roleForAddress,
  rolesForAddress,
  seatRole,
  sortCases,
} from "../src/lib/chainstate.js";

const OWNER = "GOWNERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const RESEARCHER = "GRESEARCHERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const PAYOUT = "GPAYOUTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const AUDITOR = "GAUDITORAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const STRANGER = "GOTHERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function makeCase(overrides = {}) {
  return {
    id: 1n,
    program_id: 1n,
    researcher: RESEARCHER,
    payout: PAYOUT,
    severity: 2,
    amount: 1000n,
    bond: 100n,
    bond_state: 0,
    status: 0,
    committed_at: 1000n,
    ack_by: 1100n,
    triage_by: 2000n,
    decide_by: 3000n,
    disclose_by: 4000n,
    acked_at: 0n,
    triaged_at: 0n,
    decided_at: 0n,
    approved_at: 0n,
    disclosed_at: 0n,
    escalated: false,
    escalated_at: 0n,
    seat: OWNER,
    auditors: [AUDITOR],
    auditor_approvals: [],
    spam_votes: [],
    paid_total: 0n,
    tranche1_paid: false,
    tranche2_paid: false,
    duplicate_of: 0n,
    ...overrides,
  };
}

const program = {
  id: 1n,
  owner: OWNER,
  pool: 10000n,
  reserved: 0n,
  tiers: [100n, 500n, 1000n, 5000n],
  bond_amount: 100n,
  ack_window: 100n,
  triage_window: 900n,
  decide_window: 1000n,
  disclose_window: 1000n,
  auditors: [AUDITOR],
  paused: false,
  created_at: 900n,
};

describe("median and percentile", () => {
  test("median odd count", () => {
    assert.equal(median([30, 10, 20]), 20);
  });

  test("median even count averages the middle pair", () => {
    assert.equal(median([40, 10, 30, 20]), 25);
  });

  test("median accepts BigInt and ignores invalid entries", () => {
    assert.equal(median([10n, "20", null, undefined, NaN]), 15);
  });

  test("median of nothing is null, never zero", () => {
    assert.equal(median([]), null);
    assert.equal(median(null), null);
  });

  test("percentile 50 equals median and ends clamp", () => {
    assert.equal(percentile([10, 20, 30, 40], 50), 25);
    assert.equal(percentile([10, 20, 30, 40], 0), 10);
    assert.equal(percentile([10, 20, 30, 40], 100), 40);
    assert.equal(percentile([], 90), null);
  });
});

describe("ghostScore", () => {
  test("zero cases is insufficient data, never 100", () => {
    const result = ghostScore(program, []);
    assert.equal(result.score, null);
    assert.equal(result.label, "Insufficient data");
    assert.equal(result.sample, 0);
    assert.equal(result.medianAckSecs, null);
    assert.equal(result.ackRate, null);
    assert.equal(result.paidAmount, "0");
  });

  test("sample under 3 is insufficient data", () => {
    const cases = [
      makeCase({ id: 1n, acked_at: 1010n }),
      makeCase({ id: 2n, acked_at: 1020n }),
    ];
    const result = ghostScore(program, cases);
    assert.equal(result.score, null);
    assert.equal(result.label, "Insufficient data");
    assert.equal(result.sample, 2);
    assert.equal(result.medianAckSecs, 15);
  });

  test("duplicates do not count toward the sample", () => {
    const cases = [
      makeCase({ id: 1n, acked_at: 1010n }),
      makeCase({ id: 2n, acked_at: 1020n }),
      makeCase({ id: 3n, status: 8, duplicate_of: 1n }),
    ];
    assert.equal(ghostScore(program, cases).sample, 2);
    assert.equal(ghostScore(program, cases).score, null);
  });

  test("known fixture matches the published formula", () => {
    // ack diffs 50, 100, 150: median 100, ack window 100, penalty 20.
    // ack rate 3/4: penalty 7.5. Escalation rate 1/4: penalty 12.5.
    // Score: 100 - 20 - 7.5 - 12.5 = 60.
    const cases = [
      makeCase({
        id: 1n,
        acked_at: 1050n,
        triaged_at: 1100n,
        decided_at: 1200n,
        status: 6,
        paid_total: 9007199254740993n,
      }),
      makeCase({
        id: 2n,
        acked_at: 1100n,
        triaged_at: 1150n,
        decided_at: 1300n,
        status: 5,
        paid_total: 7n,
      }),
      makeCase({
        id: 3n,
        acked_at: 1150n,
        triaged_at: 1200n,
        decided_at: 1400n,
        status: 4,
      }),
      makeCase({
        id: 4n,
        status: 3,
        escalated: true,
        escalated_at: 1200n,
        seat: RESEARCHER,
      }),
    ];
    const result = ghostScore(program, cases);
    assert.equal(result.score, 60);
    assert.equal(result.label, "Slow");
    assert.equal(result.sample, 4);
    assert.equal(result.medianAckSecs, 100);
    assert.equal(result.medianDecideSecs, 300);
    assert.equal(result.ackRate, 0.75);
    assert.equal(result.escalationRate, 0.25);
    // Case 3 acked after ack_by, case 4 escalated on the ack stage.
    assert.equal(result.missedDeadlines, 2);
    assert.equal(result.paidCases, 2);
    assert.equal(result.paidAmount, "9007199254741000");
  });

  test("instant acks with no escalation score 100", () => {
    const cases = [1n, 2n, 3n].map((id) =>
      makeCase({ id, acked_at: 1000n, status: 1 }),
    );
    const result = ghostScore(program, cases);
    assert.equal(result.score, 100);
    assert.equal(result.label, "Responsive");
    assert.equal(result.missedDeadlines, 0);
  });

  test("total ghosting scores at the floor", () => {
    const cases = [1n, 2n, 3n].map((id) =>
      makeCase({
        id,
        status: 3,
        escalated: true,
        escalated_at: 1200n,
        seat: RESEARCHER,
      }),
    );
    const result = ghostScore(program, cases);
    // 100 - 50 escalation - 30 ack rate - 20 median penalty = 0.
    assert.equal(result.score, 0);
    assert.equal(result.label, "Ghosting");
    assert.equal(result.missedDeadlines, 3);
  });

  test("cases from other programs are excluded when ids are present", () => {
    const cases = [
      makeCase({ id: 1n, acked_at: 1010n }),
      makeCase({ id: 2n, acked_at: 1020n }),
      makeCase({ id: 3n, acked_at: 1030n }),
      makeCase({ id: 4n, program_id: 2n, escalated: true, status: 3 }),
    ];
    const result = ghostScore(program, cases);
    assert.equal(result.sample, 3);
    assert.equal(result.escalationRate, 0);
  });

  test("formula text documents sample, penalties, and labels", () => {
    assert.match(GHOST_FORMULA_TEXT, /Fewer than 3 sampled cases/);
    assert.match(GHOST_FORMULA_TEXT, /escalation rate x 50/);
    assert.match(GHOST_FORMULA_TEXT, /median ack seconds/);
    assert.ok(!GHOST_FORMULA_TEXT.includes(String.fromCharCode(8212)));
  });
});

describe("paginate and completeness", () => {
  const items = Array.from({ length: 25 }, (_, i) => i + 1);

  test("more than 10 items paginate with a short last page", () => {
    const page1 = paginate(items, 1, 10);
    assert.deepEqual(page1.pageItems, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(page1.pages, 3);
    assert.equal(page1.total, 25);
    assert.equal(page1.hasPrev, false);
    assert.equal(page1.hasNext, true);

    const page3 = paginate(items, 3, 10);
    assert.deepEqual(page3.pageItems, [21, 22, 23, 24, 25]);
    assert.equal(page3.hasPrev, true);
    assert.equal(page3.hasNext, false);
  });

  test("page clamps into range", () => {
    assert.equal(paginate(items, 99, 10).page, 3);
    assert.equal(paginate(items, 0, 10).page, 1);
    assert.equal(paginate(items, -5, 10).page, 1);
    assert.deepEqual(paginate([], 4, 10), {
      pageItems: [],
      page: 1,
      pages: 1,
      total: 0,
      hasPrev: false,
      hasNext: false,
    });
  });

  test("completeness label never overclaims", () => {
    assert.equal(completenessLabel(10, 42), "Loaded 10 of 42");
    assert.equal(completenessLabel(42, 42), "Loaded all 42");
    assert.equal(completenessLabel(0, 0), "Loaded 0 of 0");
  });
});

describe("filters and sorting", () => {
  const cases = [
    makeCase({ id: 1n, status: 6, severity: 3, amount: 5000n }),
    makeCase({ id: 2n, status: 7, severity: 1, researcher: STRANGER }),
    makeCase({ id: 3n, status: 6, severity: 2, program_id: 2n }),
    makeCase({ id: 4n, status: 0, severity: 2 }),
  ];

  test("filterCases by status, severity, program, researcher", () => {
    assert.deepEqual(
      filterCases(cases, { status: 6 }).map((c) => Number(c.id)),
      [1, 3],
    );
    assert.deepEqual(
      filterCases(cases, { status: [6, 7] }).map((c) => Number(c.id)),
      [1, 2, 3],
    );
    assert.deepEqual(
      filterCases(cases, { severity: 2, programId: 1n }).map((c) =>
        Number(c.id),
      ),
      [4],
    );
    assert.deepEqual(
      filterCases(cases, { researcher: RESEARCHER }).map((c) => Number(c.id)),
      [1, 3, 4],
    );
  });

  test("filterCases query matches status and severity names", () => {
    assert.deepEqual(
      filterCases(cases, { query: "paid" }).map((c) => Number(c.id)),
      [1, 3],
    );
    assert.deepEqual(
      filterCases(cases, { query: "critical" }).map((c) => Number(c.id)),
      [1],
    );
    assert.equal(filterCases(cases, {}).length, 4);
    assert.equal(filterCases(cases).length, 4);
  });

  test("filterPrograms by owner, auditor, paused, query", () => {
    const programs = [
      program,
      { ...program, id: 2n, owner: STRANGER, paused: true, auditors: [] },
    ];
    assert.deepEqual(
      filterPrograms(programs, { owner: OWNER }).map((p) => Number(p.id)),
      [1],
    );
    assert.deepEqual(
      filterPrograms(programs, { auditor: AUDITOR }).map((p) => Number(p.id)),
      [1],
    );
    assert.deepEqual(
      filterPrograms(programs, { paused: true }).map((p) => Number(p.id)),
      [2],
    );
    assert.equal(filterPrograms(programs, { query: "gowner" }).length, 1);
  });

  test("sortCases is stable, exact for BigInt, and does not mutate", () => {
    const input = [
      makeCase({ id: 1n, amount: 9007199254740993n }),
      makeCase({ id: 2n, amount: 9007199254740992n }),
      makeCase({ id: 3n, amount: 5n }),
    ];
    const desc = sortCases(input, "amount", "desc");
    assert.deepEqual(desc.map((c) => Number(c.id)), [1, 2, 3]);
    const asc = sortCases(input, "amount", "asc");
    assert.deepEqual(asc.map((c) => Number(c.id)), [3, 2, 1]);
    assert.deepEqual(input.map((c) => Number(c.id)), [1, 2, 3]);
  });
});

describe("passportStats", () => {
  const cases = [
    makeCase({
      id: 1n,
      status: 6,
      bond_state: 1,
      paid_total: 1000n,
      approved_at: 1500n,
      attestation_hash: new Uint8Array([0, 0, 7]),
    }),
    makeCase({
      id: 2n,
      status: 8,
      duplicate_of: 1n,
      bond_state: 1,
      program_id: 2n,
    }),
    makeCase({
      id: 3n,
      status: 7,
      bond_state: 2,
      decided_at: 1400n,
      program_id: 2n,
    }),
    makeCase({ id: 4n, status: 1, bond_state: 0, acked_at: 1050n }),
    makeCase({
      id: 5n,
      status: 10,
      bond_state: 1,
      decided_at: 1400n,
      program_id: 3n,
    }),
    makeCase({ id: 6n, status: 6, researcher: STRANGER, paid_total: 5n }),
  ];

  test("counts only the researcher cases with defined outcomes", () => {
    const stats = passportStats(cases, RESEARCHER);
    assert.equal(stats.filed, 5);
    assert.equal(stats.accepted, 1);
    assert.equal(stats.resolved, 4);
    assert.equal(stats.open, 1);
    assert.equal(stats.paid, 1);
    assert.equal(stats.fullyPaid, 1);
    assert.equal(stats.duplicates, 1);
    // Status 7 plus the closed-after-rejection status 10 case.
    assert.equal(stats.rejected, 2);
    assert.equal(stats.paidAmount, "1000");
    assert.equal(stats.bondsHeld, 1);
    assert.equal(stats.bondsRefunded, 3);
    assert.equal(stats.bondsSlashed, 1);
    assert.equal(stats.bondRefundedAmount, "300");
    assert.equal(stats.attestations, 1);
    assert.equal(stats.programsParticipated, 3);
    assert.deepEqual(stats.programIds, ["1", "2", "3"]);
  });

  test("unknown or missing address yields zeros", () => {
    assert.equal(passportStats(cases, "GNOBODY").filed, 0);
    assert.equal(passportStats(cases, null).filed, 0);
    assert.equal(passportStats(cases, null).paidAmount, "0");
  });

  test("zero attestation hash does not count", () => {
    const zero = [
      makeCase({ attestation_hash: new Uint8Array(32) }),
      makeCase({ id: 2n, attestation_hash: "0000" }),
    ];
    assert.equal(passportStats(zero, RESEARCHER).attestations, 0);
  });
});

describe("caseTimeline", () => {
  test("events are chronological with missed deadline markers", () => {
    const timeline = caseTimeline(
      makeCase({
        acked_at: 1150n,
        triaged_at: 1300n,
        decided_at: 1500n,
        approved_at: 1600n,
        disclosed_at: 1700n,
        status: 9,
      }),
    );
    assert.deepEqual(
      timeline.map((e) => e.kind),
      [
        "committed",
        "deadline-missed",
        "acked",
        "triaged",
        "decided",
        "approved",
        "disclosed",
      ],
    );
    assert.equal(timeline[1].at, 1100);
    assert.equal(timeline[1].label, "Ack deadline missed");
    const times = timeline.map((e) => e.at);
    assert.deepEqual(times, [...times].sort((a, b) => a - b));
  });

  test("escalation marks the stage it fired on, once", () => {
    const timeline = caseTimeline(
      makeCase({
        acked_at: 1050n,
        status: 3,
        escalated: true,
        escalated_at: 2100n,
        seat: RESEARCHER,
      }),
    );
    assert.deepEqual(
      timeline.map((e) => e.kind),
      ["committed", "acked", "deadline-missed", "escalated"],
    );
    assert.equal(timeline[2].label, "Triage deadline missed");
    assert.equal(timeline[2].at, 2000);
  });

  test("open overdue stage needs an explicit now", () => {
    const open = makeCase({ status: 0 });
    assert.deepEqual(
      caseTimeline(open).map((e) => e.kind),
      ["committed"],
    );
    assert.deepEqual(
      caseTimeline(open, 1500).map((e) => e.kind),
      ["committed", "deadline-missed"],
    );
  });
});

describe("roles", () => {
  test("roleForAddress resolves each chain role", () => {
    const c = makeCase();
    assert.equal(roleForAddress(c, program, RESEARCHER), "researcher");
    assert.equal(roleForAddress(c, program, OWNER), "program-owner");
    assert.equal(roleForAddress(c, program, AUDITOR), "auditor");
    assert.equal(roleForAddress(c, program, PAYOUT), "payout");
    assert.equal(roleForAddress(c, program, STRANGER), "public");
    assert.equal(roleForAddress(c, program, null), "public");
  });

  test("rolesForAddress keeps overlapping roles, seat included", () => {
    const escalated = makeCase({
      status: 3,
      escalated: true,
      escalated_at: 1200n,
      seat: RESEARCHER,
    });
    assert.deepEqual(rolesForAddress(escalated, program, RESEARCHER), [
      "researcher",
      "seat",
    ]);
    assert.deepEqual(rolesForAddress(makeCase(), program, OWNER), [
      "program-owner",
      "seat",
    ]);
  });

  test("seatRole matches local wallets against the chain seat", () => {
    const wallets = {
      program: OWNER,
      researcher: { publicKey: RESEARCHER },
      payout: { address: PAYOUT },
    };
    assert.equal(seatRole(makeCase(), wallets), "program");
    assert.equal(
      seatRole(makeCase({ seat: RESEARCHER, escalated: true }), wallets),
      "researcher",
    );
    assert.equal(seatRole(makeCase({ seat: STRANGER }), wallets), null);
    assert.equal(seatRole(makeCase(), null), null);
    assert.equal(
      seatRole(makeCase(), [{ role: "program", address: OWNER }]),
      "program",
    );
  });
});
