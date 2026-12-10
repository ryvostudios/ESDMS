export const events = [
  { type: "ROTATION_ENTITLEMENT_EARNED", module: "rotation", category: "ROTATION", title: "You earned rotation days",
    describe: (p) => (p.days ? `${p.days} day(s), usable until ${p.expiresOn ?? "no expiry"}` : null), link: () => "/workforce/me?tab=Rotation" },
];
