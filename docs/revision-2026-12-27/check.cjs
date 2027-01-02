// Run from backend with node -r ts-node/register/transpile-only path/to/check.cjs <short revision>
const rev = process.argv[2],
  mod = (p) => require(process.cwd() + "/src/modules/" + p + ".ts");
const org = "11111111-1111-4111-8111-111111111111";
async function main() {
  if (["eb015a9", "8875158"].includes(rev)) {
    const { recordManualPayment } = mod("payments/payments.service");
    const payload = {
      requestId: "R",
      accountId: "F",
      amountCents: 100n,
      method: "CASH",
      paidAt: null,
      externalReference: null,
      notes: null,
    };
    const tx = {
      account: { findFirst: async () => ({ id: "F" }) },
      $queryRaw: async () => [],
      payment: {
        findFirst: async () => ({
          ...payload,
          id: "P",
          paidAt: new Date(),
          allocations: [{ paymentId: "P", chargeId: "A", amountCents: 100n }],
          advances: [],
        }),
      },
    };
    const replay = await recordManualPayment(
      tx,
      org,
      { ...payload, chargeId: "B" },
      null,
    );
    console.log(
      rev,
      "requested B, replayed:",
      replay.replayed,
      "returned:",
      replay.allocations[0].chargeId,
    );
  }
  if (rev === "8875158") {
    const { rulesPlan } = mod("imports/plan"),
      { correctRowDni, correctPlan, previewBatch } = mod(
        "imports/imports.service",
      );
    const rows = ["Ana", "Luis"].map((name, i) => ({
      name: "Sheet" + i,
      rows: [
        ["Apellido y Nombre", "DNI", "Categoria"],
        ["Prueba, " + name, i ? "22333444" : "", "Activo"],
      ],
    }));
    const batch = {
      id: "i",
      status: "READY",
      rows,
      plan: { ...rulesPlan(rows), sheet: 0 },
      dniCorrections: {},
    };
    const tx = {
      $queryRaw: async () => [],
      importBatch: {
        findFirst: async () => batch,
        update: async ({ data }) => Object.assign(batch, data),
      },
      person: { findMany: async () => [] },
    };
    await correctRowDni(tx, org, "i", 1, "11333444");
    await correctPlan(tx, org, "i", { ...batch.plan, sheet: 1 });
    const result = await previewBatch(tx, org, batch);
    console.log(
      rev,
      "sheet 2 original:",
      rows[1].rows[1][1],
      "preview:",
      result.preview.people.map((p) => [p.firstName, p.dni]),
    );
  }
  if (rev === "f5109b5") {
    const { syncPayment } = mod("payments/online.service");
    let read = 0,
      account,
      closed;
    const tx = {
      $executeRawUnsafe: async () => {},
      $queryRaw: async () => [],
      paymentIntegration: {
        findFirst: async () => ({
          providerUserId: ++read === 1 ? "A" : "B",
          tokenExpiresAt: new Date(Date.now() + 600000),
          accessTokenEnc: "mock",
        }),
      },
      webhookEvent: {
        updateMany: async ({ where, data }) => {
          closed = [where.OR, data.outcome];
        },
      },
    };
    const services = {
      client: { $transaction: (f) => f(tx) },
      crypto: { decrypt: () => "mock" },
      payments: {
        id: "test",
        refreshBeforeMs: 1,
        getPayment: async (t, id, c) => {
          account = c.accountId;
          return null;
        },
      },
    };
    await syncPayment(services, org, "resource", "test", "A");
    console.log(rev, "event A, consulted:", account, "closed:", closed);
  }
  if (rev === "f5109b5") {
    const { startAccountCheckout, disconnectAccount } = mod(
      "payments/online.service",
    );
    mod("finance/ledger.service").getAccountStatement = async () => ({
      charges: [{ id: "Jan", concept: "Jan", outstandingCents: 100n }],
    });
    const row = {
      organizationId: org,
      status: "CONNECTED",
      provider: "test",
      providerUserId: "A",
      accessTokenEnc: "mock",
      tokenExpiresAt: new Date(Date.now() + 600000),
    };
    let intent,
      active = 0;
    const tx = {
      $executeRawUnsafe: async () => {},
      $queryRaw: async () => [],
      paymentIntegration: {
        findFirst: async () => ({ ...row }),
        findUniqueOrThrow: async () => row,
        update: async ({ data }) => Object.assign(row, data),
      },
      paymentIntent: {
        findFirst: async () => null,
        create: async ({ data }) =>
          (intent = { ...data, id: "I", checkoutUrl: null }),
        update: async ({ data }) => Object.assign(intent, data),
        count: async ({ where }) =>
          where.checkoutUrl?.not === null && !intent.checkoutUrl ? 0 : 1,
        aggregate: async () => ({ _max: { expiresAt: intent.expiresAt } }),
      },
      paymentRetiredAccount: { upsert: async () => {} },
      auditLog: { create: async () => {} },
    };
    const client = {
      $transaction: async (f) => {
        active++;
        try {
          return await f(tx);
        } finally {
          active--;
        }
      },
    };
    const services = {
      client,
      crypto: { decrypt: () => "mock" },
      payments: {
        id: "test",
        displayName: "Test",
        refreshBeforeMs: 1,
        createCheckout: async () => {
          if (active) throw Error("transaction still active");
          await client.$transaction((t) =>
            disconnectAccount(t, org, "test", "owner"),
          );
          return { id: "pref", url: "https://example.invalid/mock" };
        },
      },
    };
    const out = await startAccountCheckout(
      services,
      org,
      "F",
      undefined,
      () => "https://example.invalid/return",
    );
    console.log(
      rev,
      "manual disconnect:",
      row.status,
      "returned URL:",
      out.url,
    );
  }
  if (rev === "2ce09e5") {
    const { getIntentResult } = mod("payments/intent-result");
    const intent = {
      status: "PAID",
      createdAt: new Date(0),
      chargeIds: ["Jan"],
      provider: "test",
    };
    const payments = [1, 2].map((i) => ({
      id: "P" + i,
      organizationId: org,
      accountId: "F",
      recordedByUserId: null,
      createdAt: new Date(i),
      method: "ONLINE",
      provider: "test",
      amountCents: 100n,
      reversal: i === 1 ? { reason: "returned" } : null,
      allocations: [
        { amountCents: 100n, chargeId: "Jan", charge: { concept: "January" } },
      ],
    }));
    const tx = {
      paymentIntent: { findFirst: async () => intent },
      payment: {
        findFirst: async ({ where: w, orderBy: o }) =>
          payments
            .filter(
              (p) =>
                p.organizationId === w.organizationId &&
                p.accountId === w.accountId &&
                p.recordedByUserId === w.recordedByUserId &&
                p.method === w.method &&
                p.createdAt >= w.createdAt.gte &&
                p.allocations.some((a) =>
                  w.allocations.some.chargeId.in.includes(a.chargeId),
                ),
            )
            .sort((a, b) =>
              o.createdAt === "desc"
                ? b.createdAt - a.createdAt
                : a.createdAt - b.createdAt,
            )[0],
      },
    };
    console.log(
      rev,
      "original receipt P1, got:",
      (await getIntentResult(tx, org, "F", "I1")).receipt?.id,
    );
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
