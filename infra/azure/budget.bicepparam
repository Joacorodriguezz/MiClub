using 'budget.bicep'

// Sin valor por defecto: si falta, el despliegue falla.
param alertEmail = readEnvironmentVariable('MICLUB_ALERT_EMAIL')
