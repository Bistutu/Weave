package workspace

import (
	"context"
	"database/sql"
	"errors"
)

var errSeeded = errors.New("demo can only be seeded in a new database")

type sampleTask struct {
	title, status, owner, notes string
	dep, parent                 int // One-based index within the project.
}

type sampleProject struct {
	name, color string
	tasks       []sampleTask
}

var firstProject = sampleProject{"周末去看海", "blue", []sampleTask{
	{"定下目的地和日期", "done", "", "周六一早出发，周日傍晚返程。挑一个车程两小时内的海边小城。", 0, 0},
	{"安排交通和住宿", "doing", "我", "先确定去程车次，再订离海边步道近的住宿。", 1, 0},
	{"比较两班动车", "review", "", "对比抵达时间和车站到住宿的距离，确认后就可以买票。", 0, 2},
	{"预订一晚住宿", "todo", "", "确认车次后再订。优先选可取消、离步道不超过十五分钟的房间。", 3, 2},
	{"确认入住时间", "todo", "", "问清最晚入住时间，以及到达前能否寄存行李。", 4, 4},
	{"做好出发清单", "todo", "", "", 0, 0},
	{"装好常用物品", "doing", "", "充电线、便携水壶、防晒和一件防风外套。", 0, 6},
	{"存好车票和地址", "todo", "", "把车次、住宿地址和入住说明放到一个能离线看的位置。", 4, 6},
	{"挑一条海边散步路线", "todo", "", "留半天走海边步道，也留一条下雨时可以去的室内路线。", 0, 0},
}}

// SeedDemo installs a fictional workspace only if the database has never been edited.
func (s *Store) SeedDemo(ctx context.Context) error {
	_, err := s.write(ctx, func(tx *sql.Tx) (Change, error) {
		var revision int64
		if err := tx.QueryRowContext(ctx, "SELECT revision FROM workspace_meta").Scan(&revision); err != nil {
			return Change{}, err
		}
		if revision != 0 {
			return Change{}, errSeeded
		}
		projects := []sampleProject{
			{"FluentRead", "violet", []sampleTask{
				{"确认翻译交互方案", "done", "我", "已对齐入口、语言选择和状态展示。", 0, 0},
				{"实现浏览器翻译入口", "doing", "Codex", "接好本地翻译入口、加载状态和错误回退。", 1, 0},
				{"截图复评与验收", "todo", "我", "对照桌面与窄屏截图，核对布局、状态提示和键盘操作。修复之后重跑关键场景。", 2, 2},
				{"整理跨浏览器回归用例", "review", "Claude", "覆盖空状态、首次加载、失败恢复和窄屏。", 0, 2},
			}},
			{"GoMusic", "blue", []sampleTask{
				{"梳理歌单导入路径", "done", "我", "整理来源、目标平台和导入失败场景。", 0, 0},
				{"大歌单导入回归", "review", "Codex", "复核导入总数、重复条目和失败后的重试。", 1, 0},
				{"准备发布包", "todo", "我", "收齐回归结果后构建并检查发布包。", 2, 0},
				{"Deezer 网络诊断", "waiting", "我", "等待服务器网络恢复，随后复测连通性。", 0, 3},
			}},
			{"搬进新家", "amber", []sampleTask{
				{"定下搬家日期", "done", "我", "周六搬家，下午可以在新家收货。", 0, 0},
				{"预约搬家公司", "doing", "家人", "比较两家报价，确认楼层和大件家具是否另收费。", 1, 0},
				{"确认上门时间", "todo", "我", "预约后核对上门时间，并把地址和停车位置发给师傅。", 2, 2},
				{"核对钥匙交接时间", "todo", "", "确认周五几点取钥匙，把房东的联系方式记在这里。", 1, 0},
			}},
		}
		for _, p := range projects {
			if err := insertSampleProject(ctx, tx, s.fts5, p); err != nil {
				return Change{}, err
			}
		}
		return Change{}, nil
	})
	if errors.Is(err, errSeeded) {
		return nil
	}
	return err
}

func insertSampleProject(ctx context.Context, tx *sql.Tx, fts5 bool, sample sampleProject) error {
	project, err := insertProject(ctx, tx, ProjectInput{Name: sample.name, Color: sample.color})
	if err != nil {
		return err
	}
	ids := make([]int64, 1, len(sample.tasks)+1)
	for index, item := range sample.tasks {
		fields := TaskFields{ProjectID: project.ID, Owner: item.owner, Status: item.status, Notes: item.notes}
		if item.dep != 0 {
			fields.DependsOn = []int64{ids[item.dep]}
		}
		task, err := insertTask(ctx, tx, fts5, item.title, fields, ids[item.parent], (int64(index)+1)*positionStep)
		if err != nil {
			return err
		}
		ids = append(ids, task.ID)
	}
	return nil
}
