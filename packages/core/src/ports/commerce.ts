import type { Offer, SizeChart } from "../models/offer";

export const Cap = {
  Search: "search",
  Detail: "detail",
  SizeChart: "size_chart",
  Price: "price",
  Reviews: "reviews",
  Cart: "cart",
  Order: "order",
  Booking: "booking",
} as const;
export type Cap = (typeof Cap)[keyof typeof Cap];

export interface SearchFilters {
  readonly category?: string;
  readonly priceMax?: number;
  readonly size?: string;
}

export interface PriceQuote {
  readonly skuId: string;
  readonly amount: number;
  readonly currency: string;
  readonly at: string;
}

export type ConfirmationToken = string & { readonly __brand: "ConfirmationToken" };

export interface CartRef {
  readonly id: string;
}

export interface CartResult {
  readonly cartRef: CartRef;
}

export interface OrderResult {
  readonly orderId: string;
  readonly status: "submitted" | "confirmed";
}

export interface TimeSlot {
  readonly start: string;
  readonly end: string;
}

export interface BookingResult {
  readonly bookingId: string;
  readonly status: "submitted" | "confirmed";
}

export interface CommerceProvider {
  readonly id: string;
  readonly capabilities: ReadonlySet<Cap>;
  search(query: string, filters: SearchFilters): Promise<Offer[]>;
  getOffer(offerId: string): Promise<Offer>;
  getSizeChart(productId: string): Promise<SizeChart | null>;
  getPrice(skuId: string): Promise<PriceQuote>;
}

export interface CommerceActions {
  addToCart(skuId: string, qty: number, confirm: ConfirmationToken): Promise<CartResult>;
  placeOrder(cart: CartRef, confirm: ConfirmationToken): Promise<OrderResult>;
  book(serviceId: string, slot: TimeSlot, confirm: ConfirmationToken): Promise<BookingResult>;
}
