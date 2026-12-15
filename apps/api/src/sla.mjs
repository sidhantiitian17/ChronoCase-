// SLA for one ticket at a moment in time, using the shared deck formulas:
// slack = (min(LCD, check-in) - now) - H_holiday (regional calendar + simulated desk outages) - H_dependency - H_priority.
import { slackMinutes, slaState, qscore, holidayReserve } from '@chronocase/shared';
import { deskOutages } from './simulation.mjs';

/** The agency must carry its Region row (regionRef): its working calendar is tenant data. */
export const AGENCY_WITH_CALENDAR = { regionRef: true };

export function computeSla({ now, bookingCase, ticket, agency, repeatCount }) {
  const deadline = deadlineOf(bookingCase);
  const calendar = agency.regionRef ?? null; // no calendar: nothing is reserved for closed days
  const holiday = holidayReserve({ now, deadline, calendar, extraClosures: deskOutages(agency.organizationId, agency.region) });
  const slack = slackMinutes({
    now,
    lcd: bookingCase.lcd,
    checkIn: bookingCase.checkIn,
    priority: ticket.priority,
    financePending: ticket.financePending,
    dmcPending: ticket.dmcPending,
    holidayMinutes: holiday.minutes,
  });
  return {
    slaState: slaState(slack, repeatCount),
    slackMinutes: slack,
    qscore: qscore({ slack, tier: agency.tier, repeatCount }),
    holidayMinutes: holiday.minutes,
    closures: holiday.closures,
  };
}

/** Columns stored on Ticket (holiday details are recomputed on read). */
export const storedSla = ({ slaState, slackMinutes, qscore }) => ({ slaState, slackMinutes, qscore });

export function deadlineOf(bookingCase) {
  const times = [bookingCase.lcd, bookingCase.checkIn].filter(Boolean).map(d => new Date(d).getTime());
  return times.length ? new Date(Math.min(...times)) : null;
}
