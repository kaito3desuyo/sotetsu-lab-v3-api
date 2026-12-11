import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
    type Relation,
} from 'typeorm';
import { CalendarModel } from './calendar.model.js';

import type { OperationMode } from '../../domain/calendar-kind.js';

/** 臨時カレンダーの設定。行があるカレンダーが臨時。 */
@Entity({
    name: 'calendar_special_settings',
})
@Index(['calendarId'], { unique: true })
export class CalendarSpecialSettingModel {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column('uuid')
    calendarId!: string;

    @Column('varchar', { length: 16 })
    operationMode!: OperationMode;

    @CreateDateColumn({ type: 'timestamptz', precision: 3 })
    createdAt!: Date;

    @UpdateDateColumn({ type: 'timestamptz', precision: 3 })
    updatedAt!: Date;

    @ManyToOne(() => CalendarModel, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'calendar_id' })
    readonly calendar?: Relation<CalendarModel>;
}
