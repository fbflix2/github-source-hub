-- Reject invalid monetary values at the persistence boundary.
-- NOT VALID keeps historic incident evidence without permitting new billable negative orders.
ALTER TABLE public.orders ADD CONSTRAINT orders_billable_amounts_nonnegative
CHECK ((total >= 0 AND total < 'Infinity'::numeric AND subtotal >= 0 AND subtotal < 'Infinity'::numeric)
       OR status IN ('cancelled','refunded')) NOT VALID;

ALTER TABLE public.order_items ADD CONSTRAINT order_items_price_and_qty_nonnegative
CHECK (price >= 0 AND price < 'Infinity'::numeric AND quantity >= 0) NOT VALID;

ALTER TABLE public.wallet_transactions ADD CONSTRAINT wallet_purchases_cannot_credit
CHECK (type <> 'purchase' OR (amount <= 0 AND amount > '-Infinity'::numeric)) NOT VALID;
