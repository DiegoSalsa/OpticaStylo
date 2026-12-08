"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import Icon from "@/components/ui/icon";
import { announceStoreCartChange, ensureStoreCart, formatClp, storeAvailabilityLabel, readStoreResponse } from "@/utils/store-client";

const categories = { ACCESSORY: "Accesorio", FRAME: "Marco", OTHER: "Producto", PRESCRIPTION_LENS: "Cristal óptico", TREATMENT: "Tratamiento" };
const branchStockLabels = { UNCOUNTED: "Inventario sin conteo inicial", UNCONFIGURED: "Disponibilidad pendiente de configurar", ON_DEMAND: "Bajo pedido" };

function ProductArt({ category, small = false }) {
  return <div className={`${category === "FRAME" ? "detail-frame" : "detail-category"} ${small ? "detail-art--small" : ""}`}>{category === "FRAME" ? <><span /><i /><span /></> : <Icon name={category === "ACCESSORY" ? "sparkle" : "eye"} size={small ? 32 : 64} />}</div>;
}

function ProductImage({ image, preload = false, thumbnail = false }) {
  return <Image alt={image.alt} className={`detail-photo${thumbnail ? " detail-thumbnail-photo" : ""}`} fill preload={preload} sizes="(max-width: 960px) 100vw, 55vw" src={image.url} />;
}

export default function ProductDetail({ productId }) {
  const router = useRouter();
  const [product, setProduct] = useState(null);
  const [related, setRelated] = useState([]);
  const [quantity, setQuantity] = useState(1);
  const [selectedImage, setSelectedImage] = useState(0);
  const [selectedPrescriptionLensId, setSelectedPrescriptionLensId] = useState("");
  const [status, setStatus] = useState("loading");
  const [message, setMessage] = useState("");
  const [editingCart, setEditingCart] = useState(false);
  const [purchaseSentinel, setPurchaseSentinel] = useState(null);
  const [purchasePinned, setPurchasePinned] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const data = await readStoreResponse(await fetch(`/api/store/products/${productId}`, { signal: controller.signal }));
        setProduct(data);
        setSelectedImage(0);
        const edit = new URLSearchParams(window.location.search).get("editCart") === "1";
        setEditingCart(edit);
        if (edit) {
          const cart = await ensureStoreCart({ forShopping: true });
          setQuantity(cart.items.find((item) => item.productId === data.id)?.quantity ?? 1);
          setSelectedPrescriptionLensId(cart.items.find((item) => item.mountFrameProductId === data.id)?.productId ?? "");
        } else setSelectedPrescriptionLensId("");
        const result = await readStoreResponse(await fetch(
          `/api/store/products?category=${data.category}&page=1&pageSize=4`,
          { signal: controller.signal },
        ));
        setRelated(result.items.filter((item) => item.id !== data.id).slice(0, 3));
        setStatus("ready");
      } catch (error) { if (error.name !== "AbortError") { setMessage(error.message); setStatus("error"); } }
    }
    void load();
    return () => controller.abort();
  }, [productId]);

  useEffect(() => {
    if (!purchaseSentinel) return;

    const headerHeight = document.querySelector(".public-header")?.offsetHeight ?? 0;
    const observer = new IntersectionObserver(([entry]) => {
      setPurchasePinned(entry.intersectionRatio < 1);
    }, { rootMargin: `-${headerHeight}px 0px 0px`, threshold: 1 });

    observer.observe(purchaseSentinel);
    return () => observer.disconnect();
  }, [purchaseSentinel]);

  async function addToCart() {
    setStatus("adding"); setMessage("");
    try {
      const cart = await ensureStoreCart({ forShopping: true });
      const requestedItems = [{
        productId: product.id,
        quantity: editingCart ? quantity : (cart.items.find((item) => item.productId === product.id)?.quantity ?? 0) + quantity,
      }];
      if (selectedPrescriptionLensId) {
        const existingLens = cart.items.find((item) => (
          item.productId === selectedPrescriptionLensId
          && item.mountFrameProductId === product.id
        ));
        requestedItems.push({
          mountFrameProductId: product.id,
          productId: selectedPrescriptionLensId,
          quantity: editingCart ? quantity : (existingLens?.quantity ?? 0) + quantity,
        });
      }
      const savedCart = await readStoreResponse(await fetch("/api/store/cart/items", {
        body: JSON.stringify({ items: requestedItems, replaceFrameProductId: editingCart ? product.id : null }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      }));
      announceStoreCartChange(savedCart);
      setMessage(editingCart ? "Configuración actualizada. Tu receta se conserva en el carrito." : selectedPrescriptionLensId
        ? "Marco y cristales agregados. Antes de pagar debes registrar una receta lista."
        : "Producto agregado. Tu carrito quedó guardado en este dispositivo.");
      setStatus("ready");
      router.push(selectedPrescriptionLensId ? "/carrito#receta" : "/carrito");
    } catch (error) { setMessage(error.message); setStatus("ready"); }
  }

  if (status === "loading") return <main className="detail-page"><div className="detail-loading" aria-label="Cargando producto" /></main>;
  if (status === "error") return <main className="detail-page"><div className="detail-state"><h1>No pudimos abrir este producto</h1><p>{message}</p><Link className="button button--primary" href="/tienda">Volver al catálogo</Link></div></main>;

  const images = product.images ?? [];
  const activeImage = images[selectedImage] ?? null;
  const prescriptionLenses = product.lensOptions ?? [];
  const selectedPrescriptionLens = prescriptionLenses.find(
    (lens) => lens.id === selectedPrescriptionLensId,
  );
  const pickupBranches = product.availability?.branches?.filter((branch) => branch.pickupEnabled) ?? [];
  const totalPrice = (product.unitPriceCents + (selectedPrescriptionLens?.unitPriceCents ?? 0)) * quantity;

  return <main className="detail-page">
    <nav className="breadcrumbs" aria-label="Migas de pan"><Link href="/">Inicio</Link><span>/</span><Link href="/tienda">Catálogo</Link><span>/</span><span>{product.name}</span></nav>
    <div className="detail-grid">
      <section className="detail-gallery" aria-label={`Galería de ${product.name}`}>
        <div className="detail-visual">
          {product.isTestData && <span className="detail-published">Producto de prueba</span>}
          {activeImage ? <ProductImage image={activeImage} preload /> : <ProductArt category={product.category} />}
        </div>
        {images.length > 1 && <div className="detail-thumbnails">{images.map((image, index) => <button aria-label={`Mostrar ${image.alt}`} aria-pressed={index === selectedImage} key={image.url} onClick={() => setSelectedImage(index)} type="button"><ProductImage image={image} thumbnail /></button>)}</div>}
      </section>

      <section className="detail-copy">
        <p className="eyebrow">{categories[product.category]}</p>
        <h1>{product.name}</h1>
        <span className={product.availability?.available ? "detail-available" : "detail-consult"}>{storeAvailabilityLabel(product)}</span>
        <div className="detail-purchase-anchor">
          <span ref={setPurchaseSentinel} className="detail-purchase-sentinel" aria-hidden="true" />
          <div className="detail-actions" data-pinned={purchasePinned}>
            <strong className="detail-price" aria-live="polite">{formatClp(totalPrice)}</strong>
            <button className="button button--primary" disabled={status === "adding" || !product.availability?.available} onClick={addToCart} type="button">
              {status === "adding" ? "Guardando…" : editingCart ? "Guardar configuración" : "Agregar al carrito"}
            </button>
            {message && <p className="detail-message" role="status">{message} <Link href="/carrito">Ver carrito</Link></p>}
          </div>
        </div>
        {product.virtualTryOn && (
          <Link className="detail-try-on-link" href={product.virtualTryOn.url}>
            <Icon name="eye" size={18} /> <span>Pruébate este marco en 3D</span>
          </Link>
        )}
        <div className="detail-choice">
          <h2>Cantidad</h2>
          <div className="quantity">
            <button aria-label="Disminuir cantidad" disabled={quantity === 1} onClick={() => setQuantity((value) => Math.max(1, value - 1))} type="button">−</button>
            <strong>{quantity}</strong>
            <button aria-label="Aumentar cantidad" disabled={quantity === 99} onClick={() => setQuantity((value) => Math.min(99, value + 1))} type="button">+</button>
          </div>
        </div>
        {prescriptionLenses.length > 0 && (
          <fieldset className="lens-options">
            <legend>Cristales</legend>
            <label className="lens-option">
              <input checked={!selectedPrescriptionLensId} name="prescriptionLens" onChange={() => setSelectedPrescriptionLensId("")} type="radio" />
              <span>No necesito receta — solo marco</span>
            </label>
            {prescriptionLenses.map((lens) => (
              <label className="lens-option" key={lens.id}>
                <input checked={selectedPrescriptionLensId === lens.id} name="prescriptionLens" onChange={() => setSelectedPrescriptionLensId(lens.id)} type="radio" />
                <span>{lens.name}<small>+{formatClp(lens.unitPriceCents)}{lens.requiresPrescription ? " · Requiere receta" : ""}{lens.isTestData ? " · Datos de prueba" : ""}</small></span>
              </label>
            ))}
          </fieldset>
        )}
        <details className="detail-disclosure">
          <summary>Detalles del producto</summary>
          {product.description && <p>{product.description}</p>}
          <dl>
            <div><dt>Código</dt><dd>{product.sku}</dd></div>
            {product.specifications?.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
          {product.category === "FRAME" && (
            <p><Link href="/#tipos-de-cristales">Comparar tipos de cristales y valores referenciales</Link></p>
          )}
        </details>
        {pickupBranches.length > 0 && (
          <details className="detail-disclosure">
            <summary>Retiro por sucursal</summary>
            <dl>
              {pickupBranches.map((branch) => (
                <div key={branch.id}>
                  <dt>{branch.name}</dt>
                  <dd>{branchStockLabels[branch.state] ?? (branch.available ? `${branch.quantity} disponibles` : "Agotado")}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </section>
    </div>

    {related.length > 0 && <section className="related"><div><p className="eyebrow">También te puede gustar</p><h2>Más productos publicados</h2></div><div className="related-grid">{related.map((item) => <article key={item.id}><Link className="related-art" href={`/tienda/${item.id}`}>{item.images?.[0] ? <ProductImage image={item.images[0]} /> : <ProductArt category={item.category} small />}</Link><p>{categories[item.category]}</p><h3><Link href={`/tienda/${item.id}`}>{item.name}</Link></h3><strong>{formatClp(item.unitPriceCents)}</strong></article>)}</div></section>}
  </main>;
}
