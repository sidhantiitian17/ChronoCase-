// SLA for one ticket at a moment in time, using the shared deck formulas.
import { slackMinutes, slaState, qscore } from '@chronocase/shared';

export function computeSla({ now, bookingCase, ticket, tier, repeatCount }) {
  const slack = slackMinutes({
    now,
    lcd: bookingCase.lcd,
    checkIn: bookingCase.checkIn,
    priority: ticket.priority,
    financePending: ticket.financePending,
    dmcPending: ticket.dmcPending,
    holidayMinutes: 0,
  });
  return { slaState: slaState(slack, repeatCount), slackMinutes: slack, qscore: qscore({ slack, tier, repeatCount }) };
}

export function deadlineOf(bookingCase) {
  const times = [bookingCase.lcd, bookingCase.checkIn].filter(Boolean).map(d => new Date(d).getTime());
  return times.length ? new Date(Math.min(...times)) : null;
}
