// Presupuesto de la SUSCRIPCIÓN (no del grupo): el balanceador y las IP que crea Container Apps
// quedan en otro grupo (ME_...) y un presupuesto de grupo no los vería.
//
// OJO: un presupuesto de Azure SOLO AVISA. No apaga nada ni corta el gasto (README, "Costo").

targetScope = 'subscription'

@description('Mail que recibe las alertas. Se pasa al correr preparar.sh; no se escribe en el repo.')
param alertEmail string

@description('Tope hasta la muestra, en la moneda de facturación.')
param amount int = 60

@description('Primer día del mes en curso.')
param startDate string = utcNow('yyyy-MM-01')

param endDate string = '2027-12-31'

var thresholds = [ 25, 50, 75, 100 ]
var actual = toObject(thresholds, t => 'gastado${t}', t => {
  enabled: true
  operator: 'GreaterThanOrEqualTo'
  threshold: t
  thresholdType: 'Actual'
  contactEmails: [ alertEmail ]
})

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: 'budget-miclub-demo'
  properties: {
    category: 'Cost'
    amount: amount
    // Anual desde hoy: el tope es para todo el período hasta la muestra, no por mes.
    timeGrain: 'Annually'
    timePeriod: {
      startDate: startDate
      endDate: endDate
    }
    notifications: union(actual, {
      pronostico100: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 100
        thresholdType: 'Forecasted'
        contactEmails: [ alertEmail ]
      }
    })
  }
}
