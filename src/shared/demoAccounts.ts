/** Sample sign-ins for the demo. The PINs are shown on the page on purpose: there is nothing here to protect. */
export const DEMO_ACCOUNTS = [
  { username: 'reader', displayName: 'Peter K.', role: 'reader', pin: '135792', blurb: 'Meter reader' },
  { username: 'treasurer', displayName: 'Grace W.', role: 'treasurer', pin: '482913', blurb: 'Treasurer' },
  { username: 'manager', displayName: 'Samuel O.', role: 'manager', pin: '735201', blurb: 'Scheme manager' },
  {
    username: 'chair',
    displayName: 'Esther N.',
    role: 'viewer',
    pin: '190846',
    blurb: 'Committee chair (read only)',
  },
] as const;

/** A sample household with an unpaid bill, for the customer flow. The phone is registered to the account. */
export const DEMO_CUSTOMER = { account: 'KJ-0103', phone: '0700000103', name: 'Amina H.' } as const;

export const SCHEME_NAME = 'Kijito Community Water Scheme (sample)';
