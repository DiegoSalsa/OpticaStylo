import Link from "next/link";
import Icon from "@/components/ui/icon";
import { formatClp } from "@/utils/store-client";
import styles from "./lens-guide.module.css";

const lensTypes = [
  {
    name: "Monofocal",
    description: "Visión nítida a una sola distancia, de lejos o de cerca.",
    reference: 19990,
  },
  {
    name: "Bifocal con oblea",
    description: "Dos zonas de visión, de lejos y de cerca, separadas por una línea visible.",
    reference: 29990,
  },
  {
    name: "Invisible",
    description: "Dos o más zonas de enfoque, con una transición suave y sin línea visible.",
    reference: null,
  },
  {
    name: "Multifocal o progresivo",
    description: "Visión de lejos, a distancia intermedia y de cerca en un solo cristal.",
    reference: 39990,
  },
];

export default function LensGuide() {
  return (
    <section aria-labelledby="lens-guide-title" className={styles.guide} id="tipos-de-cristales">
      <div className={styles.heading}>
        <div>
          <h2 id="lens-guide-title">Tipos de cristales</h2>
          <p>Valores referenciales. Consulta el precio final según tu receta y marco.</p>
        </div>
        <Link href="/tienda?category=FRAME">
          Explorar marcos <Icon name="arrow" size={16} />
        </Link>
      </div>
      <ul className={styles.cards}>
        {lensTypes.map(({ name, description, reference }) => (
          <li className={styles.card} key={name}>
            <h3>{name}</h3>
            <p>{description}</p>
            <strong>{reference === null ? "Valor por cotizar" : formatClp(reference)}</strong>
          </li>
        ))}
      </ul>
    </section>
  );
}
