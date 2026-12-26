import type { ReactNode } from 'react';

export type Column<Row> = {
  key: string;
  header: string;
  /** Importes y números se alinean a la derecha para comparar dígitos. */
  align?: 'start' | 'end';
  render: (row: Row) => ReactNode;
};

type DataTableProps<Row> = {
  caption: string;
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  /** Resalta la fila (por ejemplo, un cargo vencido). Siempre acompañado de texto en alguna celda. */
  rowTone?: (row: Row) => 'bad' | undefined;
};

/**
 * Tabla semántica. En pantallas angostas cada fila se apila como bloque y cada celda
 * muestra su encabezado (data-label), sin perder la estructura para lectores de pantalla.
 */
export function DataTable<Row>({ caption, columns, rows, rowKey, rowTone }: DataTableProps<Row>) {
  return (
    <table className="table">
      <caption className="visually-hidden">{caption}</caption>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.key} scope="col" className={column.align === 'end' ? 'is-end' : undefined}>
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const tone = rowTone?.(row);
          return (
            <tr key={rowKey(row)} className={tone ? `row--${tone}` : undefined}>
              {columns.map((column) => (
                <td
                  key={column.key}
                  data-label={column.header}
                  className={column.align === 'end' ? 'is-end' : undefined}
                >
                  {column.render(row)}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
