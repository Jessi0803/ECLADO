-- TEST only. A box with a reserved carrier reference cannot be replaced.
alter table public.cvs_ecpay_label_test
  add constraint cvs_ecpay_label_test_box_fkey foreign key (order_id,box)
    references public.order_shipment_boxes(order_id,box_no) on delete restrict;
