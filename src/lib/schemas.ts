import { z } from 'zod';

const counts = z.object({ adult: z.number().int(), child: z.number().int(), infant: z.number().int() });
const itinerary = z.object({ trip: z.enum(['outbound', 'return']), flight_ids: z.array(z.uuid()).min(1).max(3) });
const quoteBase = { itineraries: z.array(itinerary).min(1).max(2), passengers: counts, currency: z.string().length(3) };

export const quoteSchema = z.object(quoteBase);
export const createBookingSchema = z.object({
  ...quoteBase,
  quoted_total: z.object({ amount: z.number().int(), currency: z.string().length(3) }),
});
export const paySchema = z.object({ method: z.string() });
export const passengersSchema = z.object({
  contact: z.object({ email: z.string(), phone: z.string() }),
  passengers: z.array(
    z.object({
      type: z.enum(['adult', 'child', 'infant']),
      first_name: z.string(), last_name: z.string(), dob: z.string(), nationality: z.string(),
      passport: z.object({ number: z.string(), expires: z.string(), country: z.string() }).nullish(),
    }),
  ).max(9),
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const searchSchema = z.object({
  from: z.string().length(3), to: z.string().length(3), date: z.string(), passengers: counts,
  cabin: z.enum(['economy', 'premium', 'business']), currency: z.string().length(3),
  leg: z.enum(['outbound', 'return']).default('outbound'),
  outbound_itinerary: z.array(z.uuid()).min(1).max(3).optional(),
  filters: z.object({
    max_stops: z.number().int().min(0).max(2).optional(), max_price: z.number().int().min(0).optional(),
    airlines: z.array(z.string().length(2)).optional(), depart_between: z.tuple([hhmm, hhmm]).optional(), baggage: z.boolean().optional(),
  }).optional(),
  sort: z.enum(['cheapest', 'fastest', 'earliest']).optional(),
});
const email = z.string().trim().max(254).pipe(z.email());
export const registerSchema = z.object({ email, password: z.string().min(8).max(200), name: z.string().trim().min(1).max(100) });
export const loginSchema = z.object({ email: z.string().trim().min(1), password: z.string().min(1) });
export const lookupSchema = z.object({ pnr: z.string().trim().regex(/^[A-Za-z0-9]{6}$/), email });
export const patchMeSchema = z.object({
  name: z.string().trim().min(1).max(100), locale: z.enum(['id', 'en']), currency: z.string().length(3),
}).partial();
const reason =z.string().trim().min(1).max(500);
export const refundRequestSchema = z.object({ reason });
export const refundRejectSchema = z.object({ reason });
export const adminListSchema = z.object({
  status: z.enum(['PENDING', 'TICKETED', 'EXPIRED', 'CANCELLED', 'REFUND_REQUESTED', 'REFUNDED']).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
});
export const meBookingsSchema = adminListSchema.omit({ q: true });
