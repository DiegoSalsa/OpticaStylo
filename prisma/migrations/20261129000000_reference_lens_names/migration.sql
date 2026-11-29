-- Ajusta los productos referenciales de la línea base. Los precios y SKU se conservan.
UPDATE products AS product
SET name = lens.name
FROM (VALUES
  ('PRUEBA-CRISTAL-MONOF', 'Cristal monofocal de prueba', 'Monofocal'),
  ('PRUEBA-CRISTAL-AZUL', 'Cristal con filtro azul de prueba', 'Bifocal con oblea'),
  ('PRUEBA-CRISTAL-PROG', 'Cristal progresivo de prueba', 'Multifocal o progresivo')
) AS lens(sku, previous_name, name)
WHERE product.sku = lens.sku
  AND product.name = lens.previous_name
  AND product.category = 'PRESCRIPTION_LENS'
  AND product.is_test_data;
