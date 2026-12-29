-- Invented catalogue. The tax IDs start with zeros so that they do not look like a real company's.
-- Runs after every migration, so it must stay safe to repeat.
INSERT INTO suppliers (id, name, tax_id, aliases) VALUES
  (1, 'Pebblewick Office Supplies Inc.', '00-0000001', '{Pebblewick,Pebblewick Office Supplies}'),
  (2, 'Quillmere Coffee Roasters Ltd', 'GB000000002', '{Quillmere Coffee}'),
  (3, 'Falkenbruck Verpackungen GmbH', 'DE000000003', '{Falkenbruck Packaging}')
ON CONFLICT DO NOTHING;

INSERT INTO items (id, supplier_id, sku, description) VALUES
  (1, 1, 'PW-100', 'A4 copy paper, 500 sheets'),
  (2, 1, 'PW-210', 'Black gel pen, box of 12'),
  (3, 1, 'PW-305', 'Desk lamp, adjustable'),
  (4, 1, 'PW-420', 'Lever arch file, blue'),
  (5, 2, 'QC-01', 'House blend beans, 1 kg'),
  (6, 2, 'QC-02', 'Decaf beans, 1 kg'),
  (7, 2, 'QC-10', 'Paper filters, pack of 100'),
  (8, 3, 'FB-1001', 'Cardboard box 30 x 20 x 15 cm'),
  (9, 3, 'FB-1002', 'Cardboard box 60 x 40 x 40 cm'),
  (10, 3, 'FB-2001', 'Packing tape, brown, 66 m'),
  (11, 3, 'FB-3001', 'Bubble wrap roll, 50 m')
ON CONFLICT DO NOTHING;
