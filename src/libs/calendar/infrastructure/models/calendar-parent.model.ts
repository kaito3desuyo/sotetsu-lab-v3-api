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

/** 臨時カレンダー（calendarId）が、どの定期カレンダー（parentCalendarId）に属するか。 */
@Entity({
    name: 'calendar_parents',
})
@Index(['calendarId', 'parentCalendarId'], { unique: true })
@Index(['parentCalendarId'])
export class CalendarParentModel {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column('uuid')
    calendarId!: string;

    @Column('uuid')
    parentCalendarId!: string;

    @CreateDateColumn({ type: 'timestamptz', precision: 3 })
    createdAt!: Date;

    @UpdateDateColumn({ type: 'timestamptz', precision: 3 })
    updatedAt!: Date;

    @ManyToOne(() => CalendarModel, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'calendar_id' })
    readonly calendar?: Relation<CalendarModel>;

    @ManyToOne(() => CalendarModel, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'parent_calendar_id' })
    readonly parentCalendar?: Relation<CalendarModel>;
}
