// Labelled examples used to check the intent classifier and to calibrate link bands.
// Synthetic, written for ChronoCase; none are real customer messages.

/** [text, expected intent] — phrased so that a single keyword does not decide them. */
export const INTENT_EXAMPLES = [
  ['Third reminder: the money for the cancelled Jumeirah stay has still not come back to us', 'REFUND::STATUS'],
  ['When will the cancellation amount be credited? Booking was cancelled 10 days ago', 'REFUND::STATUS'],
  ['Refund received but 40 percent was deducted, that is not what the policy says', 'REFUND::PARTIAL'],
  ['Please move the stay to 20-23 January, flights were rescheduled', 'AMENDMENT::DATE_CHANGE'],
  ['Guest would like two extra nights at the same property', 'AMENDMENT::DATE_CHANGE'],
  ['Passport says Mohammed, voucher says Mohamed, please fix the spelling', 'AMENDMENT::NAME_CHANGE'],
  ['Front desk has no reservation under this guest, he is standing at reception now', 'VOUCHER_CHECKIN::NOT_FOUND'],
  ['Hotel refused to let the family in, saying they are overbooked tonight', 'VOUCHER_CHECKIN::CHECKIN_DENIED'],
  ['Hotelbeds XML shows a different LCD and the hold got released before payment', 'TECH_ISSUE::XML_SYNC'],
  ['Rates on the supplier feed do not match what the portal shows', 'TECH_ISSUE::XML_SYNC'],
  ['The agency portal throws an error page when we try to download vouchers', 'TECH_ISSUE::PORTAL_ERROR'],
  ['Hotel kept a full night as no-show charge although the guest cancelled for a flight delay, can they waive it', 'REFUND::SUPPLIER_PENALTY_WAIVER'],
  ['Supplier charged cancellation penalty, please request a waiver from the hotel', 'REFUND::SUPPLIER_PENALTY_WAIVER'],
  ['Guest needs early check-in and a baby cot in the room', 'AMENDMENT::SPECIAL_REQUEST'],
  ['Can you ask the property for a connecting room and a late checkout', 'AMENDMENT::SPECIAL_REQUEST'],
];

/** [contact A, contact B, same request?, needs a semantic model?] — used to check the link bands.
 * Pairs marked true in the 4th slot are paraphrases with few shared words: only FastEmbed is expected to catch them. */
export const LINK_PAIRS = [
  ['Refund still not received for the cancelled Dubai booking', 'Following up again, the refund for our cancelled Dubai booking has not arrived', true],
  ['Where is the refund for the Jumeirah cancellation', 'Chasing the Jumeirah cancellation refund, still nothing credited', true],
  ['Guest wants to change check-in date to 20 Jan', 'Please amend arrival date to 20 January for the same guest', true, true],
  ['Refund still not received for the cancelled Dubai booking', 'Guest wants to change check-in date to 20 Jan', false],
  ['Hotel has no record of the booking, guest at reception', 'Refund still not received for the cancelled Dubai booking', false],
  ['Portal error when downloading the voucher', 'Please waive the cancellation penalty, guest is in hospital', false],
];
