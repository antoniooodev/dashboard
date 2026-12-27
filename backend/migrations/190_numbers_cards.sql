-- The overview keeps the cards of the numbers page in the chosen order. The
-- names of earlier layouts stay valid.
ALTER TABLE dashboard_layouts DROP CONSTRAINT dashboard_layouts_widgets_check;
ALTER TABLE dashboard_layouts ADD CONSTRAINT dashboard_layouts_widgets_check CHECK (
  cardinality(widgets)<=9
  AND widgets <@ ARRAY['activity','events','tasks','deadlines','projects',
    'states','load','progress','rhythm','spending','time','space','stock','people']::text[]
);
