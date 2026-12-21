import React, { memo } from 'react';
import type { Product } from '../../db/dexie';
import { formatMoney } from '../../lib/format';
import { useT } from '../../lib/i18n';
import { ProductImage } from '../../components/ui/ProductImage';

/**
 * One product on the POS grid.
 *
 * Memoised: ringing up an item changes one tile's quantity badge, so only that
 * tile re-renders instead of the whole visible grid.
 */
export const ProductTile = memo(function ProductTile({
  product,
  quantityInCart,
  onAdd,
}: {
  product: Product;
  /** Units of this product already in the cart; 0 when it is not in the cart. */
  quantityInCart: number;
  onAdd: (product: Product) => void;
}) {
  const t = useT();
  const outOfStock = product.stock_quantity <= 0;
  const lowStock = !outOfStock && product.stock_quantity <= product.low_stock_threshold;
  const inCart = quantityInCart > 0;

  return (
    <button
      onClick={() => onAdd(product)}
      disabled={outOfStock}
      className={`card p-2 text-left flex flex-col transition disabled:pointer-events-none
        ${outOfStock ? 'opacity-55' : 'card-hover active:scale-[0.97]'}
        ${inCart ? 'ring-2 ring-royal-500 border-royal-300' : ''}`}
    >
      <div className="relative">
        <ProductImage
          name={product.name}
          src={product.image_url}
          rounded="rounded-xl"
          className={`w-full h-20 sm:h-24 text-lg ${outOfStock ? 'grayscale' : ''}`}
        />
        {lowStock && <span className="badge-warning absolute top-1.5 left-1.5">{t('pos.low')}</span>}
        {inCart && (
          <span
            className="absolute -bottom-1 -right-1 min-w-[24px] h-6 px-1.5 rounded-full
                       bg-royal-600 text-white text-xs font-bold tabular-nums
                       flex items-center justify-center shadow-royal-glow animate-pop-in"
          >
            {quantityInCart}
          </span>
        )}
      </div>
      <div className="px-1 pt-2 flex flex-col flex-1">
        <div className="text-[13px] font-semibold leading-snug text-ink-900 line-clamp-2">{product.name}</div>
        <div className="mt-auto pt-1.5 font-display font-bold text-[15px] leading-tight tabular-nums text-ink-900">
          {formatMoney(product.price)}
        </div>
        <div className="mt-1">
          {outOfStock ? (
            <span className="badge-danger">{t('pos.outOfStock')}</span>
          ) : (
            <span className={`text-[11px] tabular-nums ${lowStock ? 'text-warning font-semibold' : 'text-ink-400'}`}>
              {t('pos.left', { count: product.stock_quantity, unit: product.unit })}
            </span>
          )}
        </div>
      </div>
    </button>
  );
});
