import type { OrderType } from '@erp/contracts';

/** 目标站预设团号前缀；清空重填必须回到同一个默认值，不能留下上一次填的团号。 */
export const DEFAULT_TOUR_CODE = 'YN-0501';
/** 目的地默认「不限」，目标站同位置就是这三个字。 */
export const DEFAULT_DESTINATION = '不限';

export interface CreateOrderFormState {
  adultCount: number | undefined;
  childCount: number | undefined;
  customerId: string | undefined;
  departureDate: string | undefined;
  orderType: OrderType;
  remark: string;
  returnDate: string | undefined;
  routeKey: string | undefined;
  routeName: string | undefined;
}

/** 页面级展示字段：不进提交体，但清空重填时要一起复位。 */
export interface CreateOrderPageState {
  bookingDate: string;
  destination: string;
  tourCode: string;
}

export interface CreateOrderResetSnapshot {
  form: CreateOrderFormState;
  page: CreateOrderPageState;
}

/**
 * 「清空重填」的完整复位快照。
 *
 * 之前 resetForm() 只重置了 form 的七个字段，团号 / 目的地 / 预定日期三个页面级 ref
 * 被漏掉：用户改过团号再点清空重填，订单号输入框还是旧值（生产实测 TMP639970 留在框里）。
 * 把复位口径收在一个纯函数里，页面直接 Object.assign，避免下次再加字段又漏一遍。
 */
export function createOrderResetSnapshot(today: string): CreateOrderResetSnapshot {
  return {
    form: {
      adultCount: 1,
      childCount: 0,
      customerId: undefined,
      departureDate: undefined,
      orderType: 'booking',
      remark: '',
      returnDate: undefined,
      routeKey: undefined,
      routeName: undefined,
    },
    page: {
      bookingDate: today,
      destination: DEFAULT_DESTINATION,
      tourCode: DEFAULT_TOUR_CODE,
    },
  };
}
