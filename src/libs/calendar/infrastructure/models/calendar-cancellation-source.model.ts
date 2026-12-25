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

/** 臨時カレンダー（specialCalendarId）が運休させうる定期側カレンダー（cancellableCalendarId）。 */
@Entity({
    name: 'calendar_cancellation_sources',
})
@Index(['cancellableCalendarId', 'specialCalendarId'], { unique: true })
@Index(['specialCalendarId'])
export class CalendarCancellationSourceModel {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column('uuid')
    cancellableCalendarId!: string;

    @Column('uuid')
    specialCalendarId!: string;

    @CreateDateColumn({ type: 'timestamptz', precision: 3 })
    createdAt!: Date;

    @UpdateDateColumn({ type: 'timestamptz', precision: 3 })
    updatedAt!: Date;

    @ManyToOne(() => CalendarModel, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'cancellable_calendar_id' })
    readonly cancellableCalendar?: Relation<CalendarModel>;

    @ManyToOne(() => CalendarModel, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'special_calendar_id' })
    readonly specialCalendar?: Relation<CalendarModel>;
}
