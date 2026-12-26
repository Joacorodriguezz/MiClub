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
 * muestra su encabezado (data-label). Los roles ARIA explícitos son necesarios: al pasar
 * las celdas a `display: block`, algunos navegadores dejan de exponer la tabla como tal.
 */
export function DataTable<Row>({ caption, columns, rows, rowKey, rowTone }: DataTableProps<Row>) {
  return (
    <table className="table" role="table">
      <caption className="visually-hidden">{caption}</caption>
      <thead role="rowgroup">
        <tr role="row">
          {columns.map((column) => (
            <th key={column.key} scope="col" role="columnheader" className={column.align === 'end' ? 'is-end' : undefined}>
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map((row) => {
          const tone = rowTone?.(row);
          return (
            <tr key={rowKey(row)} role="row" className={tone ? `row--${tone}` : undefined}>
              {columns.map((column) => (
                <td
                  key={column.key}
                  role="cell"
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
