import ScrollableTable from "@/components/internal/scrollable-table";

function stockStatus(item, lowStockThreshold) {
  if (item.mode === "ON_DEMAND") return ["Bajo pedido", "order"];
  if (item.mode === "UNCONFIGURED") return ["Configurar en catálogo", "pending"];
  if (item.onHand === null) return ["Sin conteo", "pending"];
  if (item.available === 0) return ["Agotado", "empty"];
  if (item.available <= lowStockThreshold) return ["Stock bajo", "pending"];
  return ["Disponible", "available"];
}

function BranchStock({ item, branches }) {
  const locations = new Map(item.locations.map((stock) => [stock.branchId, stock]));
  return (
    <ul className="inventory-stock-locations">
      {branches.map((branch) => {
        const stock = locations.get(branch.id);
        const [label] = stockStatus({ ...item, onHand: stock?.onHand ?? null, available: stock?.available });
        return (
          <li key={branch.id}>
            <strong>{branch.name}</strong>
            <span>{item.mode === "TRACKED" && stock
              ? `${stock.onHand} físicas · ${stock.reserved} reservadas · ${stock.available} disponibles`
              : label}</span>
          </li>
        );
      })}
    </ul>
  );
}

export default function InventoryStockTable({ branches, consolidated, items, lowStockThreshold, onManage }) {
  const showAction = !consolidated;
  return (
    <>
      <h2 id="inventory-stock-title">Existencias por producto</h2>
      {items.length === 0 ? <p>Sin productos para esta búsqueda.</p> : (
        <ScrollableTable label="Columnas de existencias">
          <table aria-labelledby="inventory-stock-title" className={consolidated ? "inventory-stock-consolidated" : undefined}>
            <thead>
              <tr>
                <th scope="col">Producto</th>
                {consolidated ? <th scope="col">Existencias por sucursal</th> : (
                  <>
                    <th scope="col">Físicas</th>
                    <th scope="col">Reservadas</th>
                    <th scope="col">Disponibles</th>
                    <th scope="col">Estado</th>
                    {showAction && <th scope="col">Acción</th>}
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const [label, tone] = stockStatus(item, lowStockThreshold);
                const tracked = item.mode === "TRACKED";
                return (
                  <tr key={item.id}>
                    <th scope="row">{item.name}<small>{item.sku}</small></th>
                    {consolidated ? <td><BranchStock branches={branches} item={item} /></td> : (
                      <>
                        <td>{tracked ? item.onHand ?? "—" : "—"}</td>
                        <td>{item.reserved}</td>
                        <td>{tracked ? item.available ?? "—" : "—"}</td>
                        <td><span className="inventory-status" data-tone={tone}>{label}</span></td>
                        {showAction && <td>
                          <button aria-label={`Gestionar ${item.sku}`}
                            className="app-button app-button--soft inventory-movement"
                            onClick={() => onManage(item)} type="button">
                            Gestionar
                          </button>
                        </td>}
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableTable>
      )}
    </>
  );
}
