// Identifies how player workloads are allocated, so pre-lock predictions saved under
// an older method are regenerated.
export const PLAYER_PROJECTION_METHOD = 3;

// Player props in Best Bets, from Week 13 of 2026: priced by the usage model
// (api-lib/propUsageModel.js), on the server only. The owner chose to run it live and track
// every result: it backtested at about break-even (52% won on 167 bets, Weeks 6-11), so it
// is not proven. The older projection method lost (44% of 135) and never prices props.
// Where the usage model isn't supplied (the browser preview), props stay held.
export const PLAYER_PROPS_HELD = false;
// The Weekly Multi may include player props from Week 13 (owner's choice, 2026-12-01), but
// only props the usage model priced: anytime TD and other untested markets stay out.
export const MULTI_PLAYER_PROPS_HELD = false;
