import { X } from 'lucide-react';

export default function LegalModal({ tipo, onClose }) {
  if (!tipo) return null;

  const esTyc = tipo === 'tyc';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.55)',
        zIndex: 60,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{ width: '100%', maxWidth: 560, maxHeight: '85dvh', overflowY: 'auto', textAlign: 'left' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0, color: 'var(--alcer-blue)' }}>
            {esTyc ? 'Términos y Condiciones — Alcer+ (v1.1)' : 'Política de Privacidad — Alcer+ (v1.0)'}
          </h3>
          <button type="button" className="btn btn-outline" style={{ padding: 6 }} onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {esTyc ? (
          <div style={{ fontSize: '0.9rem', color: 'var(--text)', lineHeight: 1.55 }}>
            <p><strong>1. Organizador:</strong> El programa de fidelización <strong>Alcer+</strong> es administrado por <strong>Supermercado Alcer</strong>, con domicilio en Av. Garré 626, Carlos Tejedor, Provincia de Buenos Aires.</p>
            <p><strong>2. Participación y edades:</strong> El acceso es gratuito. Los menores de 13 años no pueden registrarse. Cuando esté habilitada la franja de 13 a 17 años, se requiere la autorización de un adulto responsable dentro de las 72 horas y quedan restringidos todos los beneficios exclusivos para mayores de 18 años.</p>
            <p><strong>3. Modalidades de acumulación (Puntos o Pesos Alcer):</strong> Supermercado Alcer podrá operar el programa bajo la modalidad de <em>Sistema de Puntos</em> o bajo la modalidad de <em>Pesos Alcer ($ Alcer)</em>, según la configuración vigente informada en la aplicación. Los créditos se acumulan al escanear el código QR emitido en caja (o ticket habilitado) sobre el importe neto efectivamente abonado. Ni los puntos ni los Pesos Alcer constituyen dinero de curso legal ni son canjeables por efectivo.</p>
            <p><strong>4. Vencimiento, topes y canjes:</strong> Cada lote acreditado tiene una vigencia informada en la aplicación y se consume por orden de vencimiento (primero los más antiguos). En modo Puntos, los beneficios del catálogo están sujetos a stock y puntaje mínimo. En modo Pesos Alcer, el saldo acumulado puede aplicarse como descuento directo en compras en Supermercado Alcer respetando el monto mínimo y los topes diarios vigentes. Ante devoluciones o errores de carga, Supermercado Alcer podrá registrar movimientos compensatorios auditados.</p>
            <p><strong>5. Modificaciones:</strong> Cualquier modificación de las condiciones esenciales o cambio de modalidad del programa será informada previamente a los participantes conforme a la Ley 24.240 de Defensa del Consumidor, respetando el valor acumulado mediante conversión transparente.</p>
          </div>
        ) : (
          <div style={{ fontSize: '0.9rem', color: 'var(--text)', lineHeight: 1.55 }}>
            <p><strong>1. Responsable del tratamiento:</strong> <strong>Supermercado Alcer</strong> (Av. Garré 626, Carlos Tejedor) es responsable de los datos personales recopilados a través de la aplicación Alcer+, conforme a la Ley 25.326 de Protección de Datos Personales.</p>
            <p><strong>2. Datos recopilados:</strong> Nombre y apellido, correo electrónico (mediante Google), fecha de nacimiento, localidad, género (opcional) e historial de compras, puntos y canjes. En caso de menores de 13 a 17 años autorizados, el correo y teléfono del adulto responsable.</p>
            <p><strong>3. Finalidad:</strong> Administrar la cuenta del programa de fidelización, acreditar y canjear puntos, prevenir fraudes, realizar análisis estadísticos y —únicamente si el usuario presta su consentimiento opcional por separado— enviar novedades y promociones por correo electrónico.</p>
            <p><strong>4. Proveedores tecnológicos:</strong> Para operar la plataforma se utilizan servicios de infraestructura y correo de terceros (Supabase, Netlify y Brevo), que pueden implicar procesamiento en servidores ubicados en el exterior bajo estándares de seguridad contractuales.</p>
            <p><strong>5. Derechos del titular (ARCO):</strong> Podés ejercer tus derechos de acceso, rectificación, actualización o supresión/anonimización de datos, así como darte de baja de correos promocionales en cualquier momento desde tu Perfil o desde el enlace al pie de cada correo. La Agencia de Acceso a la Información Pública (AAIP) es el órgano de control de la Ley 25.326.</p>
          </div>
        )}

        <button type="button" className="btn btn-blue btn-full" style={{ marginTop: 14 }} onClick={onClose}>
          Entendido
        </button>
      </div>
    </div>
  );
}
